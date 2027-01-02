import {
  API_PATHS,
  type AuthContext,
  CheesesError,
  LOCAL_OWNER_AUTH_CONTEXT,
  assertWriteRole,
  isOwnerAuth,
} from "@cheeses/shared";
import type { MiddlewareHandler } from "hono";
import { isLoopbackHost, isTrustedMcpOrigin } from "../../boot/config.js";
import type { AuthStack } from "../../core/auth-stack.js";
import type { AppEnv } from "../helpers.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const PUBLIC_AUTH_PATHS = new Set<string>([
  API_PATHS.AUTH_STATUS,
  API_PATHS.AUTH_BOOTSTRAP_OWNER,
  API_PATHS.AUTH_LOGIN,
  API_PATHS.AUTH_LOGOUT,
  API_PATHS.AUTH_OIDC_LOGIN,
  API_PATHS.AUTH_OIDC_CALLBACK,
]);

const OWNER_WRITE_PREFIXES = ["/api/domains", "/api/org", "/api/libraries"] as const;

const OWNER_ALL_PREFIXES = ["/api/mcp/", "/api/settings", "/api/audit", "/api/backup"] as const;

function isOwnerOnlyEndpoint(method: string, reqPath: string): boolean {
  if (method === "GET" && reqPath === API_PATHS.AUDIT_ENTRIES) {
    return false;
  }
  if (OWNER_ALL_PREFIXES.some((prefix) => reqPath.startsWith(prefix))) {
    return true;
  }
  if (method === "POST" && reqPath === API_PATHS.AI_MODELS_TEST) {
    return true;
  }
  if (method === "GET" && reqPath === API_PATHS.AI_MODELS_PROBE_LOCAL) {
    return true;
  }
  if (
    WRITE_METHODS.has(method) &&
    OWNER_WRITE_PREFIXES.some((prefix) => reqPath.startsWith(prefix))
  ) {
    return true;
  }
  return false;
}

function isMcpHttpEndpoint(reqPath: string): boolean {
  return reqPath === API_PATHS.MCP_HTTP_ENDPOINT;
}

function extractHostWithoutPort(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const endIdx = trimmed.indexOf("]");
    return endIdx > 0 ? trimmed.slice(1, endIdx) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function assertLoopbackAndNoProxyHeaders(reqHeaders: (name: string) => string | undefined): void {
  if (reqHeaders("x-forwarded-for") || reqHeaders("x-forwarded-host") || reqHeaders("forwarded")) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "免登录模式下禁止携带代理转发请求头，本次请求已被安全拦截。",
    );
  }
  const hostHeader = reqHeaders("host");
  if (hostHeader && !isLoopbackHost(extractHostWithoutPort(hostHeader))) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "免登录模式仅允许本机回环 Host 访问。");
  }
  const originHeader = reqHeaders("origin");
  if (originHeader) {
    let originHost = "";
    try {
      originHost = new URL(originHeader).hostname;
    } catch {
      throw new CheesesError(403, "PATH_FORBIDDEN", "免登录模式下 Origin 请求头非法。");
    }
    if (!isLoopbackHost(originHost)) {
      throw new CheesesError(403, "PATH_FORBIDDEN", "免登录模式仅允许本机回环 Origin 访问。");
    }
  }
}

function assertSameOriginForWrite(
  method: string,
  reqHeaders: (name: string) => string | undefined,
  trustedOrigins: readonly string[],
): void {
  if (!WRITE_METHODS.has(method)) {
    return;
  }
  const originHeader = reqHeaders("origin");
  if (!originHeader) {
    return;
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    throw new CheesesError(403, "PATH_FORBIDDEN", "写请求 Origin 请求头非法，已被安全拦截。");
  }
  if (isTrustedMcpOrigin(originHeader, trustedOrigins)) {
    return;
  }
  const hostHeader = reqHeaders("host")?.trim().toLowerCase();
  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader) {
    return;
  }
  throw new CheesesError(403, "PATH_FORBIDDEN", "跨源写请求已被安全拦截，请从受信来源访问。", {
    remediation: "如经反向代理访问，请在 CHEESES_TRUSTED_ORIGINS 中登记受信 Origin。",
  });
}

export function requireLocalOwner(auth: AuthContext | undefined): AuthContext {
  if (!auth) {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }
  assertWriteRole(auth);
  return auth;
}

export function requireOwner(auth: AuthContext | undefined): AuthContext {
  if (!auth || auth.kind === "anonymous") {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "该操作仅限系统所有者（Owner）执行。");
  }
  return auth;
}

export interface AuthMiddlewareOptions {
  /** 无库冷启动 Welcome 模式（无 collab.sqlite 时仅按回环+禁代理头校验并注入本机 Owner）。 */
  readonly isWelcomeMode?: () => boolean;
}

/**
 * v2.0 认证与粗粒度 Owner 门禁中间件（M15 / 契约 07 §4.2 / v3.16 Welcome 门禁顺序）：
 * - Welcome 态先校验回环 Host/Origin 与禁代理头，无 collab.sqlite 时注入本机 Owner；
 * - `/mcp` 由 MCP 网关门自行校验 Origin/Host + Bearer；
 * - `disabled_local_only` 强验回环并严禁代理头（`403`）；
 * - `required` 模式下除公开认证入口外一律要求有效登录态（`401`）；
 * - 对系统配置、知识域、组织、备份与审计链校验入口执行 M15 粗粒度 Owner 门（`403`）。
 */
export function createAuthMiddleware(
  authStack: AuthStack,
  options?: AuthMiddlewareOptions,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (options?.isWelcomeMode?.()) {
      assertLoopbackAndNoProxyHeaders((name) => c.req.header(name));
      c.set("auth", LOCAL_OWNER_AUTH_CONTEXT);
      await next();
      return;
    }

    const reqPath = c.req.path;
    if (isMcpHttpEndpoint(reqPath)) {
      await next();
      return;
    }

    if (authStack.config.authMode === "disabled_local_only") {
      assertLoopbackAndNoProxyHeaders((name) => c.req.header(name));
    } else {
      assertSameOriginForWrite(
        c.req.method,
        (name) => c.req.header(name),
        authStack.config.mcpTrustedOrigins,
      );
    }

    if (PUBLIC_AUTH_PATHS.has(reqPath)) {
      try {
        const { auth } = authStack.resolveRequestContext(c.req.header("cookie"));
        c.set("auth", auth);
      } catch {
        c.set("auth", { kind: "anonymous" });
      }
      await next();
      return;
    }

    const { auth } = authStack.resolveRequestContext(c.req.header("cookie"));
    c.set("auth", auth);

    if (auth.kind === "anonymous") {
      throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
    }

    if (isOwnerOnlyEndpoint(c.req.method, reqPath)) {
      requireOwner(auth);
    }

    await next();
  };
}
