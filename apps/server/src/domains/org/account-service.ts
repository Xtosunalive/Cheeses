import crypto from "node:crypto";
import {
  type AccountSummary,
  type AuthContext,
  CheesesError,
  type CreateAccountRequest,
  type OrgUserStatus,
  type SharedSystemRole,
  type UpdateAccountRequest,
  getActorRole,
  getActorUserId,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import { hashPassword } from "../../core/auth-password.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { validateOwnerRetainedOnAccountUpdate } from "../../core/validator-v2.js";

export interface RawAccountRow {
  account_id: string;
  user_id: string;
  username: string;
  system_role: SharedSystemRole;
  oidc_subject: string | null;
  status: OrgUserStatus;
  created_at: string;
}

export function mapAccountRow(row: RawAccountRow): AccountSummary {
  return {
    account_id: row.account_id,
    user_id: row.user_id,
    username: row.username,
    system_role: row.system_role,
    oidc_subject: row.oidc_subject,
    status: row.status,
    created_at: row.created_at,
  };
}

export function createOrgAccount(
  collab: CollabSqliteEngine,
  auditChain: AuditChainManager,
  input: CreateAccountRequest,
  auth: AuthContext,
): AccountSummary {
  const now = new Date().toISOString();
  const user = collab.db
    .prepare("SELECT user_id, status FROM org_users WHERE user_id = ?")
    .get(input.user_id) as { user_id: string; status: string } | undefined;
  if (!user) {
    throw new CheesesError(404, "NOT_FOUND", "关联的组织人员不存在。");
  }
  if (user.status !== "active") {
    throw new CheesesError(422, "VALIDATION_ERROR", "已停用的组织人员不能创建登录账号。");
  }
  if (collab.db.prepare("SELECT account_id FROM accounts WHERE user_id = ?").get(input.user_id)) {
    throw new CheesesError(422, "VALIDATION_ERROR", "该组织人员已关联登录账号。");
  }
  if (collab.db.prepare("SELECT account_id FROM accounts WHERE username = ?").get(input.username)) {
    throw new CheesesError(422, "VALIDATION_ERROR", "用户名已被占用，请更换用户名。");
  }

  const accountId = crypto.randomUUID();
  const passwordHash = hashPassword(input.password);
  let auditHead: { seq: number; entryHash: string } | null = null;

  const tx = collab.db.transaction(() => {
    collab.db
      .prepare(
        `INSERT INTO accounts (
           account_id, user_id, username, password_hash, oidc_subject, system_role, status, created_at
         ) VALUES (?, ?, ?, ?, NULL, ?, 'active', ?)`,
      )
      .run(accountId, input.user_id, input.username, passwordHash, input.system_role, now);

    auditHead = auditChain.appendEntryInCurrentTx({
      actorUserId: getActorUserId(auth),
      actorRole: getActorRole(auth),
      actionId: "org.account.create",
      riskTier: "L3",
      targetRef: accountId,
      outcome: "ok",
      detailSummary: `username=${input.username}, role=${input.system_role}`,
      createdAt: now,
    });
    collab.recordSystemChangeCursor({
      family: "org_account",
      entityId: accountId,
      updatedAt: now,
    });
  });

  tx();
  if (auditHead) {
    const head = auditHead as { seq: number; entryHash: string };
    auditChain.flushExternalAnchor(head.seq, head.entryHash);
  }

  const row = collab.db
    .prepare(
      "SELECT account_id, user_id, username, system_role, oidc_subject, status, created_at FROM accounts WHERE account_id = ?",
    )
    .get(accountId) as RawAccountRow;
  return mapAccountRow(row);
}

export function updateOrgAccount(
  collab: CollabSqliteEngine,
  auditChain: AuditChainManager,
  accountId: string,
  input: UpdateAccountRequest,
  auth: AuthContext,
): AccountSummary {
  validateOwnerRetainedOnAccountUpdate(collab, accountId, input.system_role, input.status);
  const now = new Date().toISOString();

  const current = collab.db.prepare("SELECT * FROM accounts WHERE account_id = ?").get(accountId) as
    | (RawAccountRow & { password_hash: string })
    | undefined;
  if (!current) {
    throw new CheesesError(404, "NOT_FOUND", "目标账号不存在。");
  }

  let nextUserId = current.user_id;
  if (input.bind_email !== undefined) {
    const normalized = input.bind_email.trim().toLowerCase();
    const matched = collab.db
      .prepare("SELECT user_id FROM org_users WHERE lower(trim(email)) = ? AND status = 'active'")
      .all(normalized) as { user_id: string }[];
    if (matched.length !== 1) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "按邮箱匹配组织活跃人员失败，请确认该邮箱在组织目录中唯一存在且为活跃状态。",
      );
    }
    const targetUserId = matched[0]!.user_id;
    const conflictAcc = collab.db
      .prepare("SELECT account_id FROM accounts WHERE user_id = ? AND account_id != ?")
      .get(targetUserId, accountId);
    if (conflictAcc) {
      throw new CheesesError(422, "VALIDATION_ERROR", "该邮箱对应的组织人员已绑定其他账号。");
    }
    nextUserId = targetUserId;
  }

  const nextRole = input.system_role ?? current.system_role;
  const nextStatus = input.status ?? current.status;
  const nextOidcSubject =
    input.oidc_subject !== undefined ? input.oidc_subject : current.oidc_subject;
  const nextPasswordHash = input.password ? hashPassword(input.password) : current.password_hash;

  if (nextOidcSubject) {
    const conflictOidc = collab.db
      .prepare("SELECT account_id FROM accounts WHERE oidc_subject = ? AND account_id != ?")
      .get(nextOidcSubject, accountId);
    if (conflictOidc) {
      throw new CheesesError(422, "VALIDATION_ERROR", "该 OIDC 标识已绑定到其他账号。");
    }
  }

  let auditHead: { seq: number; entryHash: string } | null = null;
  const tx = collab.db.transaction(() => {
    collab.db
      .prepare(
        `UPDATE accounts
         SET user_id = ?, password_hash = ?, oidc_subject = ?, system_role = ?, status = ?
         WHERE account_id = ?`,
      )
      .run(nextUserId, nextPasswordHash, nextOidcSubject, nextRole, nextStatus, accountId);

    if (nextStatus === "disabled") {
      const nowSec = Math.floor(Date.now() / 1000);
      collab.db
        .prepare(
          "UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL",
        )
        .run(nowSec, accountId);
    }

    auditHead = auditChain.appendEntryInCurrentTx({
      actorUserId: getActorUserId(auth),
      actorRole: getActorRole(auth),
      actionId: "org.account.update",
      riskTier: "L3",
      targetRef: accountId,
      outcome: "ok",
      detailSummary: `role=${nextRole}, status=${nextStatus}`,
      createdAt: now,
    });
    collab.recordSystemChangeCursor({
      family: "org_account",
      entityId: accountId,
      updatedAt: now,
    });
  });

  tx();
  if (auditHead) {
    const head = auditHead as { seq: number; entryHash: string };
    auditChain.flushExternalAnchor(head.seq, head.entryHash);
  }

  const updated = collab.db
    .prepare(
      "SELECT account_id, user_id, username, system_role, oidc_subject, status, created_at FROM accounts WHERE account_id = ?",
    )
    .get(accountId) as RawAccountRow;
  return mapAccountRow(updated);
}
