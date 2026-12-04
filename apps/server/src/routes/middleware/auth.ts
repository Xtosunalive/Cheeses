import {
  API_PATHS,
  type AuthContext,
  CheesesError,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../helpers.js";

/**
 * 1.0 网关门 / API 门鉴权中间件（ADR-050，契约 07 §2.1/§2.4）：
 * - Web 回环请求统一注入 `LocalOwner` 上下文；M10 起 `POST /mcp` 数据门例外——
 *   该路径由 MCP 网关门（routes/mcp.ts）全权接管 Origin/Host + Bearer 双校验并
 *   注入 `AIConsumer`，全局门对 `API_PATHS.MCP_HTTP_ENDPOINT` 逐字节跳过；
 * - 全部非 GET 写路由必须过 `requireLocalOwner` 写门：非 `local_owner` 身份一律
 *   403 `ROLE_FORBIDDEN`（严拒不降级，与 `assertWriteRole` 同语义双保险）。
 */

/** 需过 LocalOwner 写门的 HTTP 方法（契约 07 §2.1：一切正式写动作）。 */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** MCP 数据门路径由 MCP 网关门全权接管，全局门跳过（其余路径语义零改动）。 */
function isMcpHttpEndpoint(path: string): boolean {
  return path === API_PATHS.MCP_HTTP_ENDPOINT;
}

/**
 * Web 回环身份注入：无条件注入 `LocalOwner`（本机 127.0.0.1 单人可信环境，
 * boot 层已硬锁回环监听；替代 0.1 临缝中间件，M8 起为正式形态）。
 */
export const injectLocalOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isMcpHttpEndpoint(c.req.path)) {
    await next();
    return;
  }
  c.set("auth", LOCAL_OWNER_AUTH_CONTEXT);
  await next();
};

/** 单次写门判定：非 `local_owner` 抛 403 ROLE_FORBIDDEN（供写路由直接复用）。 */
export function requireLocalOwner(auth: AuthContext | undefined): AuthContext {
  if (!auth || auth.role !== "local_owner") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅本机所有者（LocalOwner）可以执行写操作。", {
      remediation: "请从本机 Web 工作台发起写操作；外部 AI 客户端仅有只读权限。",
    });
  }
  return auth;
}

/**
 * 全局写方法门：挂在全部路由之前，非 GET/HEAD/OPTIONS 请求必须携带
 * `LocalOwner` 身份（读路由零影响）。挂载形态采用全局 app.use（一处收口，
 * 避免逐路由遗漏），服务层经 `command.runExclusive(task, auth)` 二次校验。
 */
export const enforceLocalOwnerWriteGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isMcpHttpEndpoint(c.req.path)) {
    // POST /mcp 由 MCP 网关门注入 AIConsumer 后全权放行（若经本门将误判 403）。
    await next();
    return;
  }
  if (WRITE_METHODS.has(c.req.method)) {
    requireLocalOwner(c.get("auth"));
  }
  await next();
};
