import crypto from "node:crypto";
import {
  type AuthSessionResponse,
  type AuthStatusResponse,
  type BootstrapOwnerRequest,
  CheesesError,
  type LoginRequest,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import { hashPassword } from "../../core/auth-password.js";
import { SESSION_COOKIE_NAME, extractCookieValue } from "../../core/auth-session.js";
import type { AuthStack } from "../../core/auth-stack.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";

/**
 * 认证域服务门面（供 `routes/auth.ts` 消费，遵守 Rule 8b-1：路由不直引 `core/auth-*` / `core/collab-*`）。
 */
export class AuthDomainService {
  constructor(
    private readonly authStack: AuthStack,
    private readonly collab: CollabSqliteEngine,
    private readonly auditChain: AuditChainManager,
  ) {}

  getStatus(cookieHeader: string | undefined): AuthStatusResponse {
    return this.authStack.getStatus(cookieHeader);
  }

  bootstrapOwner(
    input: BootstrapOwnerRequest,
    isHttpsRequest: boolean,
  ): { body: AuthSessionResponse; setCookieHeader: string } {
    if (!this.authStack.needsBootstrap()) {
      throw new CheesesError(
        403,
        "BOOTSTRAP_FORBIDDEN",
        "系统已完成初始化，不能重复引导所有者账号。",
      );
    }
    if (!this.authStack.bootstrapOwner.verifyAndConsume(input.bootstrap_token)) {
      throw new CheesesError(403, "BOOTSTRAP_FORBIDDEN", "首启引导口令无效或已失效。");
    }

    const userId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = hashPassword(input.password);
    let auditHead: { seq: number; entryHash: string } | null = null;

    const tx = this.collab.db.transaction(() => {
      this.collab.db
        .prepare(
          `INSERT INTO org_users (
             user_id, external_ref, employee_code, name, aliases_json, department_id,
             role_title, email, phone, status, source, updated_at
           ) VALUES (?, NULL, '', ?, '[]', NULL, 'Owner', ?, '', 'active', 'local', ?)`,
        )
        .run(userId, input.name.trim(), (input.email ?? "").trim(), now);

      this.collab.db
        .prepare(
          `INSERT INTO accounts (
             account_id, user_id, username, password_hash, oidc_subject, system_role, status, created_at
           ) VALUES (?, ?, ?, ?, NULL, 'owner', 'active', ?)`,
        )
        .run(accountId, userId, input.username.trim(), passwordHash, now);

      auditHead = this.auditChain.appendEntryInCurrentTx({
        actorUserId: userId,
        actorRole: "owner",
        actionId: "auth.bootstrap_owner",
        riskTier: "L3",
        targetRef: accountId,
        outcome: "ok",
        detailSummary: `username=${input.username.trim()}`,
        createdAt: now,
      });
      this.collab.recordSystemChangeCursor({
        family: "org_account",
        entityId: accountId,
        updatedAt: now,
      });
    });

    tx();
    if (auditHead) {
      this.auditChain.flushExternalAnchor(
        (auditHead as { seq: number; entryHash: string }).seq,
        (auditHead as { seq: number; entryHash: string }).entryHash,
      );
    }

    const signedCookie = this.authStack.sessions.createSession(accountId);
    const setCookieHeader = this.authStack.sessions.buildSetCookieHeader(
      signedCookie,
      this.authStack.config.cookieSecure,
      isHttpsRequest,
    );

    return {
      setCookieHeader,
      body: {
        ok: true,
        account: {
          account_id: accountId,
          username: input.username.trim(),
          system_role: "owner",
        },
        user: {
          user_id: userId,
          name: input.name.trim(),
          department_id: null,
          role_title: "Owner",
          email: (input.email ?? "").trim(),
        },
        steward_domain_ids: [],
      },
    };
  }

  login(
    input: LoginRequest,
    clientIp: string,
    isHttpsRequest: boolean,
  ): { body: AuthSessionResponse; setCookieHeader: string } {
    const { principal, signedCookie } = this.authStack.loginWithPassword(
      input.username,
      input.password,
      clientIp,
    );
    const setCookieHeader = this.authStack.sessions.buildSetCookieHeader(
      signedCookie,
      this.authStack.config.cookieSecure,
      isHttpsRequest,
    );
    return {
      setCookieHeader,
      body: {
        ok: true,
        account: principal.account,
        user: principal.user,
        steward_domain_ids: [...principal.auth.steward_domain_ids],
      },
    };
  }

  logout(cookieHeader: string | undefined, isHttpsRequest: boolean): { clearCookieHeader: string } {
    const rawCookie = extractCookieValue(cookieHeader, SESSION_COOKIE_NAME);
    if (rawCookie) {
      this.authStack.sessions.revokeSession(rawCookie);
    }
    const clearCookieHeader = this.authStack.sessions.buildClearCookieHeader(
      this.authStack.config.cookieSecure,
      isHttpsRequest,
    );
    return { clearCookieHeader };
  }

  async createOidcLoginUrl(): Promise<string> {
    if (!this.authStack.oidc) {
      throw new CheesesError(404, "NOT_FOUND", "当前服务未启用单点登录。");
    }
    const { url } = await this.authStack.oidc.createAuthorizationUrl();
    return url;
  }

  async completeOidcCallback(
    callbackUrl: URL,
    isHttpsRequest: boolean,
  ): Promise<{ body: AuthSessionResponse; setCookieHeader: string }> {
    const { principal, signedCookie } = await this.authStack.completeOidcCallback(callbackUrl);
    const setCookieHeader = this.authStack.sessions.buildSetCookieHeader(
      signedCookie,
      this.authStack.config.cookieSecure,
      isHttpsRequest,
    );
    return {
      setCookieHeader,
      body: {
        ok: true,
        account: principal.account,
        user: principal.user,
        steward_domain_ids: [...principal.auth.steward_domain_ids],
      },
    };
  }
}
