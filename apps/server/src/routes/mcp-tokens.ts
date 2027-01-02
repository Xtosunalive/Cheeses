import {
  API_PATHS,
  type AuthContext,
  CheesesError,
  McpTokenCreateRequestSchema,
  type McpTokenCreatedResponse,
  type McpTokenListResponse,
  type McpTokenRevokeResponse,
  getActorRole,
  getActorUserId,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { LocalSecurityManager } from "../core/local-security.js";
import type { McpService } from "../domains/mcp/index.js";
import { McpTokenRegistry, type McpTokenRegistryDeps } from "../domains/mcp/token-registry.js";
import type { DomainService } from "../domains/ontology/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * M18 多命名 MCP 令牌管理路由（契约 07 §4.2/§4.3 / R19 / AC-R19-01，薄路由 ≤200 行，
 * Rule 8b-1：令牌读写一律经 token-registry 门面，严禁直引 core 存储）：
 * - 列表（API_PATHS.MCP_TOKENS）：脱敏元数据列表（含已吊销项；绝无明文/哈希/前缀）；
 * - 签发（POST API_PATHS.MCP_TOKENS）：scoped_domain_ids 允许 []（0 知识域纯目录原段）或真实知识域 id
 *   （未知域 422）——响应含**一次性明文令牌**与按该令牌定制的 stdio/http 复制即可用
 *   配置；明文绝不入日志/审计/真身文件；
 * - 单独吊销（DELETE API_PATHS.MCP_TOKEN_BY_ID）：不影响其他令牌，下一次请求即 401；
 *   不存在的令牌 404，已吊销幂等成功。
 * 全部端点 `requireOwner`（非 Owner 403 ROLE_FORBIDDEN；全局中间件 Owner 门之上再加
 * 显式 handler 门，双保险且满足契约逐端点 RBAC 矩阵）。
 * **组合缝**：工厂内装配多令牌注册表并 `mcp.attachTokenRegistry`（app.ts 仅 2 行机械
 * 挂载约束下的唯一启动期注入点；stdio 入口自行装配自己的注册表实例）。
 */

export interface McpTokenRouteDeps {
  /** collab 引擎（类型经 token-registry 门面派生，路由零直引 core 存储，Rule 8b-1）。 */
  readonly collab: McpTokenRegistryDeps["collab"];
  readonly auditChain: McpTokenRegistryDeps["auditChain"];
  readonly localSecurity: LocalSecurityManager;
  readonly mcp: McpService;
  /** 知识域合法性校验数据源（domains/ontology 门面，禁直引 store）。 */
  readonly domains: DomainService;
}

function assertOwnerIdentity(auth: AuthContext | undefined): AuthContext {
  return requireOwner(auth);
}

function assertScopedDomainsExist(
  domains: DomainService,
  scopedDomainIds: readonly string[],
): void {
  const known = new Set(domains.listDomains().domains.map((domain) => domain.id));
  const unknown = [...new Set(scopedDomainIds)].filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `scoped_domain_ids 含未知知识域：${unknown.join("、")}，请刷新知识域列表后重试。`,
      {
        details: unknown.map((id) => ({ field: "scoped_domain_ids", message: `未知知识域 ${id}` })),
        remediation: "请改为选择设置页「知识域」中真实存在的自定义知识域。",
      },
    );
  }
}

export function createMcpTokenRoutes(deps: McpTokenRouteDeps): Hono<AppEnv> {
  // 每个 LibraryRuntime 在 boot/library-read-services.ts 装配独立的 McpTokenRegistry；
  // 此处通过 swappable Proxy 惰性读写当前激活库，确保 Welcome 冷启动零提前解引用。
  const registry = new McpTokenRegistry({
    collab: deps.collab,
    auditChain: deps.auditChain,
    localSecurity: deps.localSecurity,
  });

  const app = new Hono<AppEnv>();

  app.get(API_PATHS.MCP_TOKENS, (c) => {
    assertOwnerIdentity(c.get("auth"));
    const body: McpTokenListResponse = { tokens: registry.listTokenInfos() };
    return c.json(body, 200);
  });

  app.post(API_PATHS.MCP_TOKENS, async (c) => {
    const auth = assertOwnerIdentity(c.get("auth"));
    const input = await parseJsonBody(c, McpTokenCreateRequestSchema);
    assertScopedDomainsExist(deps.domains, input.scoped_domain_ids);
    const issued = registry.issueToken({
      name: input.name,
      scopedDomainIds: input.scoped_domain_ids,
      createdByUserId: getActorUserId(auth),
      actorRole: getActorRole(auth),
      expiresAt: input.expires_at ?? null,
    });
    const configs = deps.mcp.buildTokenConnectionConfigs(issued.token);
    const body: McpTokenCreatedResponse = {
      token: issued.token,
      info: issued.info,
      stdio_config: configs.stdio_config,
      http_config: configs.http_config,
    };
    return c.json(body, 200);
  });

  app.delete(API_PATHS.MCP_TOKEN_BY_ID, (c) => {
    const auth = assertOwnerIdentity(c.get("auth"));
    const tokenId = c.req.param("id");
    if (!registry.getTokenInfoById(tokenId)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的 MCP 令牌，请刷新列表后重试。");
    }
    registry.revokeById(tokenId, { userId: getActorUserId(auth), role: getActorRole(auth) });
    const body = { revoked: true } as const satisfies McpTokenRevokeResponse;
    return c.json(body, 200);
  });

  return app;
}
