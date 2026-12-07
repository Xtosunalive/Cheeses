import {
  ANONYMOUS_AUTH_CONTEXT,
  type AuthContext,
  type AuthStatusResponse,
  CheesesError,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import type { BootstrapOwnerManager } from "../boot/bootstrap-owner.js";
import type { ServerConfig } from "../boot/config.js";
import { OidcAuthenticator } from "./auth-oidc.js";
import { verifyPassword } from "./auth-password.js";
import {
  type ResolvedPrincipal,
  bindOidcSubjectConservatively,
  findAccountRowByUsername,
  resolveAccountByOidcSubject,
  resolveActivePrincipalByAccountId,
} from "./auth-principal.js";
import {
  LoginRateLimiter,
  SESSION_COOKIE_NAME,
  SessionManager,
  extractCookieValue,
} from "./auth-session.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

export interface AuthStackOptions {
  readonly config: ServerConfig;
  readonly collab: CollabSqliteEngine;
  readonly bootstrapOwner: BootstrapOwnerManager;
  readonly getStewardDomainIds: (userId: string) => readonly string[];
}

/**
 * 三态认证栈（ADR-089 / 契约 07 §4.2）：
 * - 显式支持 `required`（默认）与 `disabled_local_only`（仅回环）；
 * - 坏凭据 / 无效 Cookie 恒返 `401 UNAUTHORIZED`，绝不降级；
 * - 集成 `scrypt` 本地密码、登录滑动窗口限速、Cookie 验签与 OIDC PKCE。
 */
export class AuthStack {
  readonly config: ServerConfig;
  readonly collab: CollabSqliteEngine;
  readonly bootstrapOwner: BootstrapOwnerManager;
  readonly sessions: SessionManager;
  readonly rateLimiter = new LoginRateLimiter();
  readonly oidc: OidcAuthenticator | null;
  private readonly getStewardDomainIds: (userId: string) => readonly string[];

  constructor(options: AuthStackOptions) {
    this.config = options.config;
    this.collab = options.collab;
    this.bootstrapOwner = options.bootstrapOwner;
    this.getStewardDomainIds = options.getStewardDomainIds;
    this.sessions = new SessionManager(options.collab, options.config.sessionSecret);
    this.oidc = options.config.oidc ? new OidcAuthenticator(options.config.oidc) : null;
  }

  needsBootstrap(): boolean {
    return this.config.authMode === "required" && this.collab.countAccounts() === 0;
  }

  resolveCookiePrincipal(cookieHeader: string | undefined): ResolvedPrincipal | null {
    const rawCookie = extractCookieValue(cookieHeader, SESSION_COOKIE_NAME);
    if (!rawCookie) {
      return null;
    }
    const verified = this.sessions.verifySignedCookie(rawCookie);
    if (!verified) {
      throw new CheesesError(401, "UNAUTHORIZED", "登录会话已失效，请重新登录。");
    }
    const principal = resolveActivePrincipalByAccountId(
      this.collab.db,
      verified.accountId,
      this.getStewardDomainIds,
    );
    if (!principal) {
      throw new CheesesError(401, "UNAUTHORIZED", "账号已被停用或不存在，请重新登录。");
    }
    return principal;
  }

  resolveRequestContext(cookieHeader: string | undefined): {
    auth: AuthContext;
    principal: ResolvedPrincipal | null;
  } {
    if (this.config.authMode === "disabled_local_only") {
      return {
        auth: {
          ...LOCAL_OWNER_AUTH_CONTEXT,
          steward_domain_ids: this.getStewardDomainIds(LOCAL_OWNER_AUTH_CONTEXT.user_id),
        },
        principal: null,
      };
    }
    const principal = this.resolveCookiePrincipal(cookieHeader);
    if (!principal) {
      return { auth: ANONYMOUS_AUTH_CONTEXT, principal: null };
    }
    return { auth: principal.auth, principal };
  }

  getStatus(cookieHeader: string | undefined): AuthStatusResponse {
    if (this.config.authMode === "disabled_local_only") {
      const stewards = this.getStewardDomainIds(LOCAL_OWNER_AUTH_CONTEXT.user_id);
      return {
        auth_mode: this.config.authMode,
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
        steward_domain_ids: [...stewards],
      };
    }

    let principal: ResolvedPrincipal | null = null;
    try {
      principal = this.resolveCookiePrincipal(cookieHeader);
    } catch {
      principal = null;
    }

    return {
      auth_mode: this.config.authMode,
      authenticated: principal !== null,
      needs_bootstrap: this.needsBootstrap(),
      oidc_enabled: this.oidc !== null,
      account: principal?.account ?? null,
      user: principal?.user ?? null,
      steward_domain_ids: principal ? [...principal.auth.steward_domain_ids] : [],
    };
  }

  loginWithPassword(
    username: string,
    password: string,
    clientIp: string,
  ): { principal: ResolvedPrincipal; signedCookie: string } {
    const rateKey = `${clientIp}:${username.trim().toLowerCase()}`;
    if (this.rateLimiter.isBlocked(rateKey)) {
      throw new CheesesError(429, "RATE_LIMITED", "登录尝试过于频繁，请 5 分钟后再试。");
    }

    const row = findAccountRowByUsername(this.collab.db, username);
    if (
      !row ||
      row.account_status !== "active" ||
      row.user_status !== "active" ||
      !verifyPassword(password, row.password_hash)
    ) {
      this.rateLimiter.recordFailure(rateKey);
      throw new CheesesError(401, "UNAUTHORIZED", "用户名或密码不正确。");
    }

    this.rateLimiter.clear(rateKey);
    const principal = resolveActivePrincipalByAccountId(
      this.collab.db,
      row.account_id,
      this.getStewardDomainIds,
    );
    if (!principal) {
      throw new CheesesError(401, "UNAUTHORIZED", "账号状态异常，无法登录。");
    }
    const signedCookie = this.sessions.createSession(row.account_id);
    return { principal, signedCookie };
  }

  async completeOidcCallback(
    callbackUrl: URL,
  ): Promise<{ principal: ResolvedPrincipal; signedCookie: string }> {
    if (!this.oidc) {
      throw new CheesesError(404, "NOT_FOUND", "当前服务未启用单点登录。");
    }
    const identity = await this.oidc.handleCallback(callbackUrl);
    const existing = resolveAccountByOidcSubject(
      this.collab.db,
      identity.subject,
      this.getStewardDomainIds,
    );
    const principal =
      existing ??
      bindOidcSubjectConservatively(
        this.collab.db,
        identity.subject,
        identity.email,
        identity.emailVerified,
        this.getStewardDomainIds,
      );
    const signedCookie = this.sessions.createSession(principal.account.account_id);
    return { principal, signedCookie };
  }
}
