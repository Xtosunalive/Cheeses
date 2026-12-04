import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AI_CONSUMER_AUTH_CONTEXT,
  API_PATHS,
  CheckAnswerableRequestSchema,
  CheesesError,
} from "@cheeses/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import type { McpService } from "../domains/mcp/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * M10 本机 MCP 路由（契约 07 §2.2/§2.3，薄路由 ≤200 行，全部语义在 domains/mcp；
 * 各路由采用单 handler 形态——网关/身份闸内联为 handler 前置段，与仓内全局门惯例
 * 一致，且保证 routes-audit「同一 method+path 仅挂一次」全绿）：
 * - `POST /mcp`（数据门）：网关前置段强验 `Origin`（出现即必须回环）与 `Host`
 *   （恒须回环白名单，非法 403 `PATH_FORBIDDEN`），再验 `Authorization: Bearer
 *   <token>`（缺失/错误 401 `MCP_UNAUTHORIZED` 严拒不降级）；通过后注入
 *   `AI_CONSUMER_AUTH_CONTEXT` 并把原始 req/res 交给 SDK transport。403/401 尝试
 *   均记 `ai_audit_logs`（status=blocked，EC-15）。
 * - 三个管理/试测端点（LocalOwner 回环门）：无 Authorization 头 → 环回 Web 工作台
 *   （全局门已注入 LocalOwner）；携带有效 Bearer → AI 消费端身份，一律 403
 *   `ROLE_FORBIDDEN`（AI 只读、无管理权）；携带无效 Bearer → 401。
 */

/** 本机回环白名单（boot 层已硬锁监听回环；Host 防护核心是回环主机名，端口后缀任意合法值）。 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Host 语义：回环主机名本体或回环主机名 + 纯数字端口（"127.0.0.1:3100"/"localhost:8080"）。 */
function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(normalized)) {
    return true;
  }
  const colon = normalized.lastIndexOf(":");
  if (colon <= 0) {
    return false;
  }
  const hostPart = normalized.slice(0, colon);
  const portPart = normalized.slice(colon + 1);
  return LOOPBACK_HOSTS.has(hostPart) && /^\d+$/.test(portPart);
}

function isLoopbackOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
}

function bearerTokenOf(authorization: string | undefined): string {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    return "";
  }
  return authorization.slice("Bearer ".length).trim();
}

/** 数据门网关前置段：非法来源 403 → 非法令牌 401 → 注入 AIConsumer 放行。 */
function assertMcpGatewayPassed(c: Context<AppEnv>, mcp: McpService): void {
  const host = c.req.header("Host") ?? "";
  const origin = c.req.header("Origin");
  const originIllegal = origin !== undefined && !isLoopbackOrigin(origin);
  if (host === "" || !isLoopbackHost(host) || originIllegal) {
    mcp.auditGatewayBlock("origin");
    throw new CheesesError(403, "PATH_FORBIDDEN", "请求来源不在本机回环白名单内，已被拦截。", {
      remediation: "请从本机回环地址（127.0.0.1/localhost/[::1]）访问本 MCP 端点。",
    });
  }
  const token = bearerTokenOf(c.req.header("authorization"));
  if (!mcp.isBearerTokenValid(token)) {
    mcp.auditGatewayBlock("auth");
    throw new CheesesError(
      401,
      "MCP_UNAUTHORIZED",
      "本机访问令牌缺失或无效，请求已被严拒不降级。",
      {
        remediation: "请在本机设置页「MCP」复制最新 Bearer 令牌后重试。",
      },
    );
  }
  c.set("auth", AI_CONSUMER_AUTH_CONTEXT);
}

/** 管理端点来源+身份闸：强拦非法 Origin/Host（防跨站 CSRF 重置令牌）；无 Bearer 放行、持有效 Bearer 403。 */
function assertManagementCallerAllowed(c: Context<AppEnv>, mcp: McpService): void {
  const host = c.req.header("Host");
  const origin = c.req.header("Origin");
  const hostIllegal = host !== undefined && host !== "" && !isLoopbackHost(host);
  const originIllegal = origin !== undefined && !isLoopbackOrigin(origin);
  if (hostIllegal || originIllegal) {
    mcp.auditGatewayBlock("origin");
    throw new CheesesError(403, "PATH_FORBIDDEN", "请求来源不在本机回环白名单内，已被拦截。", {
      remediation: "请从本机回环地址（127.0.0.1/localhost/[::1]）访问本机管理接口。",
    });
  }
  const authorization = c.req.header("authorization");
  if (authorization === undefined || authorization === "") {
    return;
  }
  const token = bearerTokenOf(authorization);
  if (!mcp.isBearerTokenValid(token)) {
    throw new CheesesError(
      401,
      "MCP_UNAUTHORIZED",
      "本机访问令牌缺失或无效，请求已被严拒不降级。",
      {
        remediation: "请在本机设置页「MCP」复制最新 Bearer 令牌后重试。",
      },
    );
  }
  requireLocalOwner(AI_CONSUMER_AUTH_CONTEXT); // AI 消费端仅只读，无连接信息/重置/试测管理权
}

export function createMcpRoutes(mcp: McpService): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post(API_PATHS.MCP_HTTP_ENDPOINT, async (c) => {
    assertMcpGatewayPassed(c, mcp);
    // 经 @hono/node-server 原始 req/res 直交 SDK transport；响应已由 transport 写出。
    const raw = c.env as { incoming: IncomingMessage; outgoing: ServerResponse };
    await mcp.handleHttpRequest(raw.incoming, raw.outgoing);
    return new Response(null, { status: 200, headers: { "x-hono-already-sent": "1" } });
  });

  app.get(API_PATHS.MCP_CONNECTION_INFO, (c) => {
    assertManagementCallerAllowed(c, mcp);
    return c.json(mcp.getConnectionInfo());
  });

  app.post(API_PATHS.MCP_TOKEN_ROTATE, (c) => {
    assertManagementCallerAllowed(c, mcp);
    return c.json(mcp.rotateToken());
  });

  app.post(API_PATHS.MCP_CHECK_ANSWERABLE, async (c) => {
    assertManagementCallerAllowed(c, mcp);
    const input = await parseJsonBody(c, CheckAnswerableRequestSchema);
    return c.json(await mcp.checkAnswerableForWeb(input.question));
  });

  return app;
}
