import {
  API_PATHS,
  type AuthStatusResponse,
  CheesesError,
  LOCAL_OWNER_AUTH_CONTEXT,
  type SystemStatusResponse,
} from "@cheeses/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../routes/helpers.js";

const LIBRARY_SWITCH_PATH_RE = /^\/api\/libraries\/[^/]+\/switch$/;

/**
 * Welcome 模式路由放行白名单（契约 06 §三 12 / AC-R7-12）：
 * 仅放行认证状态、系统状态、库清单/登记、示例库挂载与切库接口，其余 `/api/*` 与 `/mcp` 全拦 503。
 */
export function isWelcomeAllowedRequest(method: string, reqPath: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET") {
    return (
      reqPath === API_PATHS.AUTH_STATUS ||
      reqPath === API_PATHS.SYSTEM_STATUS ||
      reqPath === API_PATHS.LIBRARIES
    );
  }
  if (upper === "POST") {
    return (
      reqPath === API_PATHS.LIBRARIES ||
      reqPath === API_PATHS.LIBRARY_DEMO ||
      LIBRARY_SWITCH_PATH_RE.test(reqPath)
    );
  }
  return false;
}

function buildWelcomeAuthStatus(): AuthStatusResponse {
  return {
    auth_mode: "disabled_local_only",
    authenticated: true,
    needs_bootstrap: false,
    oidc_enabled: false,
    account: {
      account_id: LOCAL_OWNER_AUTH_CONTEXT.account_id,
      username: "local-owner",
      system_role: "owner",
    },
    user: {
      user_id: LOCAL_OWNER_AUTH_CONTEXT.user_id,
      name: "本机所有者",
      department_id: null,
      role_title: "Owner",
      email: "",
    },
    steward_domain_ids: [],
  };
}

function buildWelcomeSystemStatus(): SystemStatusResponse {
  return {
    library_name: "",
    ontology_version: 1,
    last_synced_at: null,
    watcher_enabled: false,
    git_available: false,
    counts: {
      docs: 0,
      drifted_docs: 0,
      concepts: 0,
      pending_concepts: 0,
      invalid_concepts: 0,
      relations: 0,
    },
    recent_sync_events: [],
    load_error: null,
    welcome_mode: true,
    is_demo: false,
  };
}

function isGuardedWelcomeSurface(reqPath: string): boolean {
  return (
    reqPath === "/api" ||
    reqPath.startsWith("/api/") ||
    reqPath === "/mcp" ||
    reqPath.startsWith("/mcp/")
  );
}

/**
 * 无库冷启动 Welcome 门禁中间件（紧接在回环 Host/Origin + 禁代理头鉴权之后运行）：
 * - 已激活知识库时透明透传；
 * - Welcome 态下直接响应 `/api/auth/status` 与 `/api/system/status`（零 `collab.sqlite` 依赖），
 *   放行库登记/切换/示例库挂载，其余 `/api/*` 与 `/mcp` 统一拦 `503 LIBRARY_NOT_SELECTED`。
 */
export function createWelcomeMiddleware(isWelcomeMode: () => boolean): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!isWelcomeMode()) {
      await next();
      return undefined;
    }

    const method = c.req.method.toUpperCase();
    const reqPath = c.req.path;

    if (method === "GET" && reqPath === API_PATHS.AUTH_STATUS) {
      return c.json(buildWelcomeAuthStatus(), 200);
    }
    if (method === "GET" && reqPath === API_PATHS.SYSTEM_STATUS) {
      return c.json(buildWelcomeSystemStatus(), 200);
    }
    if (isWelcomeAllowedRequest(method, reqPath)) {
      await next();
      return undefined;
    }
    if (isGuardedWelcomeSurface(reqPath)) {
      throw new CheesesError(
        503,
        "LIBRARY_NOT_SELECTED",
        "尚未选择本地笔记目录，请先打开自有目录或体验示例笔记。",
      );
    }

    await next();
    return undefined;
  };
}
