import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AI_CONSUMER_AUTH_CONTEXT,
  API_PATHS,
  type AiConsumerAuthContext,
  CheckAnswerableRequestSchema,
  CheesesError,
  getActorRole,
  getActorUserId,
} from "@cheeses/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  type ServerConfig,
  deriveMcpTrustedHosts,
  deriveMcpTrustedOrigins,
  isTrustedMcpHost,
  isTrustedMcpOrigin,
} from "../boot/config.js";
import type { McpService } from "../domains/mcp/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * M10 本机 MCP 路由（契约 07 §2.2/§2.3，薄路由 ≤200 行，全部语义在 domains/mcp；
 * v2.0 M18 / R19 / ADR-094 服务化多令牌加固；各路由采用单 handler 形态——网关/身份闸
 * 内联为 handler 前置段，与仓内全局门惯例一致，且保证 routes-audit「同一 method+path
 * 仅挂一次」全绿）：
 * - `POST /mcp`（数据门）：网关前置段按 `CHEESES_TRUSTED_HOSTS / CHEESES_TRUSTED_ORIGINS`
 *   派生的受信集合强验 `Host / Origin`（fail-closed：未配置即仅回环，非法 403
 *   `PATH_FORBIDDEN`），再验 `Authorization: Bearer <token>`——经 token-registry 门面
 *   认证多命名令牌（HTTP 服务化网关**不回落**旧本机令牌；缺失/错误 401
 *   `MCP_UNAUTHORIZED` 严拒不降级；吊销即时失效），通过后注入该令牌的
 *   `AIConsumer` 身份（含 scoped_domain_ids）并把原始 req/res 交给 SDK transport。
 *   403/401 尝试均记 `ai_audit_logs`（status=blocked，EC-15）。
 * - 三个管理/试测端点（LocalOwner 受信来源门）：无 Authorization 头 → 环回 Web 工作台
 *   （全局门已注入 LocalOwner）；携带有效 Bearer（多令牌或旧本机令牌）→ AI 消费端
 *   身份一律 403 `ROLE_FORBIDDEN`（AI 只读、无管理权）；携带无效 Bearer → 401。
 * 受信集合经 boot/config 同一派生函数消费（回环默认集 ∪ 显式配置；Wave 1 只读消费，
 * 零自行重造白名单；与组合根 boot 时同一 env 读取时机，零漂移）。
 */

/** 受信集合派生（挂载时一次解析 env；与 loadServerConfig 同源同函数，fail-closed）。 */
function deriveTrustedSets(): {
  readonly hosts: readonly string[];
  readonly origins: readonly string[];
} {
  const parseCsv = (raw: string | undefined): string[] =>
    (raw ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  return {
    hosts: deriveMcpTrustedHosts(parseCsv(process.env.CHEESES_TRUSTED_HOSTS)),
    origins: deriveMcpTrustedOrigins(parseCsv(process.env.CHEESES_TRUSTED_ORIGINS)),
  };
}

function bearerTokenOf(authorization: string | undefined): string {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    return "";
  }
  return authorization.slice("Bearer ".length).trim();
}

/** 数据门网关前置段：非法来源 403 → 非法令牌 401 → 注入令牌级 AIConsumer 放行。 */
function assertMcpGatewayPassed(
  c: Context<AppEnv>,
  mcp: McpService,
  trusted: { readonly hosts: readonly string[]; readonly origins: readonly string[] },
): AiConsumerAuthContext {
  const host = c.req.header("Host") ?? "";
  const origin = c.req.header("Origin");
  const originIllegal = origin !== undefined && !isTrustedMcpOrigin(origin, trusted.origins);
  if (host === "" || !isTrustedMcpHost(host, trusted.hosts) || originIllegal) {
    mcp.auditGatewayBlock("origin");
    throw new CheesesError(
      403,
      "PATH_FORBIDDEN",
      "请求来源不在受信 Host/Origin 白名单内，已被拦截。",
      {
        remediation:
          "请从本机回环地址访问，或由系统所有者在 CHEESES_TRUSTED_HOSTS / CHEESES_TRUSTED_ORIGINS 配置受信来源。",
      },
    );
  }
  const token = bearerTokenOf(c.req.header("authorization"));
  const identity = mcp.resolveAiConsumerIdentity(token);
  if (!identity) {
    mcp.auditGatewayBlock("auth");
    throw new CheesesError(
      401,
      "MCP_UNAUTHORIZED",
      "访问令牌缺失或无效（含已吊销令牌），请求已被严拒不降级。",
      {
        remediation: "请在设置页「MCP」复制有效命名令牌（或最新 stdio 配置）后重试。",
      },
    );
  }
  return identity;
}

/** 管理端点来源+身份闸：强拦非法 Origin/Host（防跨站重置令牌）；无 Bearer 放行、持有效 Bearer 403。 */
function assertManagementCallerAllowed(
  c: Context<AppEnv>,
  mcp: McpService,
  trusted: { readonly hosts: readonly string[]; readonly origins: readonly string[] },
): void {
  const host = c.req.header("Host");
  const origin = c.req.header("Origin");
  const hostIllegal = host !== undefined && host !== "" && !isTrustedMcpHost(host, trusted.hosts);
  const originIllegal = origin !== undefined && !isTrustedMcpOrigin(origin, trusted.origins);
  if (hostIllegal || originIllegal) {
    mcp.auditGatewayBlock("origin");
    throw new CheesesError(
      403,
      "PATH_FORBIDDEN",
      "请求来源不在受信 Host/Origin 白名单内，已被拦截。",
      {
        remediation: "请从本机回环地址访问本机管理接口。",
      },
    );
  }
  const authorization = c.req.header("authorization");
  if (authorization === undefined || authorization === "") {
    return;
  }
  const token = bearerTokenOf(authorization);
  const aiIdentity = mcp.resolveAiConsumerIdentity(token);
  const legacyValid = aiIdentity === null && mcp.isBearerTokenValid(token);
  if (!aiIdentity && !legacyValid) {
    throw new CheesesError(
      401,
      "MCP_UNAUTHORIZED",
      "访问令牌缺失或无效（含已吊销令牌），请求已被严拒不降级。",
      {
        remediation: "请在设置页「MCP」复制有效命名令牌（或最新 stdio 配置）后重试。",
      },
    );
  }
  requireLocalOwner(AI_CONSUMER_AUTH_CONTEXT); // AI 消费端仅只读，无连接信息/重置/试测管理权
}

export function createMcpRoutes(
  mcp: McpService,
  config?: Pick<ServerConfig, "mcpTrustedHosts" | "mcpTrustedOrigins">,
): Hono<AppEnv> {
  const resolveTrusted = () =>
    config
      ? { hosts: config.mcpTrustedHosts, origins: config.mcpTrustedOrigins }
      : deriveTrustedSets();
  const app = new Hono<AppEnv>();

  app.post(API_PATHS.MCP_HTTP_ENDPOINT, async (c) => {
    const identity = assertMcpGatewayPassed(c, mcp, resolveTrusted());
    // 经 @hono/node-server 原始 req/res 直交 SDK transport；响应已由 transport 写出。
    const raw = c.env as { incoming: IncomingMessage; outgoing: ServerResponse };
    await mcp.handleHttpRequest(raw.incoming, raw.outgoing, identity);
    return new Response(null, { status: 200, headers: { "x-hono-already-sent": "1" } });
  });

  app.get(API_PATHS.MCP_CONNECTION_INFO, (c) => {
    assertManagementCallerAllowed(c, mcp, resolveTrusted());
    return c.json(mcp.getConnectionInfo());
  });

  app.post(API_PATHS.MCP_TOKEN_ROTATE, (c) => {
    assertManagementCallerAllowed(c, mcp, resolveTrusted());
    const auth = c.get("auth");
    return c.json(
      mcp.rotateToken(
        auth ? { userId: getActorUserId(auth), role: getActorRole(auth) } : undefined,
      ),
    );
  });

  app.post(API_PATHS.MCP_CHECK_ANSWERABLE, async (c) => {
    assertManagementCallerAllowed(c, mcp, resolveTrusted());
    const input = await parseJsonBody(c, CheckAnswerableRequestSchema);
    return c.json(await mcp.checkAnswerableForWeb(input.question));
  });

  return app;
}
