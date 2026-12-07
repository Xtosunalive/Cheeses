import crypto from "node:crypto";
import {
  type AuthAccountSummary,
  type AuthUserSummary,
  CheesesError,
  type SharedSystemRole,
  type UserAuthContext,
} from "@cheeses/shared";
import type Database from "better-sqlite3";

export interface ResolvedPrincipal {
  readonly auth: UserAuthContext;
  readonly account: AuthAccountSummary;
  readonly user: AuthUserSummary;
}

interface AccountUserRow {
  account_id: string;
  user_id: string;
  username: string;
  password_hash: string;
  system_role: SharedSystemRole;
  account_status: string;
  user_name: string;
  department_id: string | null;
  department_name: string | null;
  role_title: string;
  email: string;
  user_status: string;
}

const SELECT_ACCOUNT_BY_ID_SQL = `
  SELECT a.account_id, a.user_id, a.username, a.password_hash, a.system_role,
         a.status AS account_status, u.name AS user_name, u.department_id,
         d.name AS department_name, u.role_title, u.email, u.status AS user_status
  FROM accounts a
  JOIN org_users u ON u.user_id = a.user_id
  LEFT JOIN org_departments d ON d.dept_id = u.department_id
`;

function toResolvedPrincipal(
  row: AccountUserRow,
  stewardDomainIds: readonly string[],
): ResolvedPrincipal {
  return {
    auth: {
      kind: "user",
      account_id: row.account_id,
      user_id: row.user_id,
      system_role: row.system_role,
      steward_domain_ids: stewardDomainIds,
    },
    account: {
      account_id: row.account_id,
      username: row.username,
      system_role: row.system_role,
    },
    user: {
      user_id: row.user_id,
      name: row.user_name,
      department_id: row.department_id,
      ...(row.department_name ? { department_name: row.department_name } : {}),
      role_title: row.role_title,
      email: row.email,
    },
  };
}

export function resolveActivePrincipalByAccountId(
  db: Database.Database,
  accountId: string,
  getStewardDomainIds: (userId: string) => readonly string[],
): ResolvedPrincipal | null {
  const row = db.prepare(`${SELECT_ACCOUNT_BY_ID_SQL} WHERE a.account_id = ?`).get(accountId) as
    | AccountUserRow
    | undefined;
  if (!row || row.account_status !== "active" || row.user_status !== "active") {
    return null;
  }
  return toResolvedPrincipal(row, getStewardDomainIds(row.user_id));
}

export function findAccountRowByUsername(
  db: Database.Database,
  username: string,
): AccountUserRow | null {
  const row = db.prepare(`${SELECT_ACCOUNT_BY_ID_SQL} WHERE a.username = ?`).get(username.trim()) as
    | AccountUserRow
    | undefined;
  return row ?? null;
}

export function resolveAccountByOidcSubject(
  db: Database.Database,
  oidcSubject: string,
  getStewardDomainIds: (userId: string) => readonly string[],
): ResolvedPrincipal | null {
  const row = db.prepare(`${SELECT_ACCOUNT_BY_ID_SQL} WHERE a.oidc_subject = ?`).get(oidcSubject) as
    | AccountUserRow
    | undefined;
  if (!row || row.account_status !== "active" || row.user_status !== "active") {
    return null;
  }
  return toResolvedPrincipal(row, getStewardDomainIds(row.user_id));
}

interface OrgUserRow {
  user_id: string;
  name: string;
  department_id: string | null;
  department_name: string | null;
  role_title: string;
  email: string;
  status: string;
}

function deriveUniqueUsername(db: Database.Database, email: string, userId: string): string {
  const localPart = email.split("@")[0]?.replace(/[^a-zA-Z0-9._-]/g, "_") || "user";
  const base = localPart.length >= 2 ? localPart.slice(0, 48) : `u_${localPart}`;
  let candidate = base;
  let suffix = 1;
  while (
    db.prepare("SELECT 1 FROM accounts WHERE username = ? LIMIT 1").get(candidate) !== undefined
  ) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate || `user_${userId.slice(0, 8)}`;
}

/**
 * OIDC 保守首次绑定与自动建号（R2 / 契约 07 §4.2）：
 * - 仅当 `email_verified === true` 且在 `org_users` 唯一匹配 1 名活跃人员时放行：
 *   - 若该人员已有活跃 `accounts` 记录 → 绑定 `oidc_subject`；
 *   - 若尚无 `accounts` 记录 → 自动创建 `system_role = "contributor"` 账号并绑定（绝不自建 `org_users`）；
 * - 未匹配或匹配多人一律返 `403 OIDC_ACCOUNT_UNBOUND`，并在 details 带回已验证邮箱供 Owner 后台绑定。
 */
export function bindOidcSubjectConservatively(
  db: Database.Database,
  oidcSubject: string,
  email: string | undefined,
  emailVerified: boolean,
  getStewardDomainIds: (userId: string) => readonly string[],
): ResolvedPrincipal {
  const normalizedEmail = email?.trim().toLowerCase() ?? "";
  if (!emailVerified || normalizedEmail.length === 0) {
    throw new CheesesError(
      403,
      "OIDC_ACCOUNT_UNBOUND",
      "该单点登录账号尚未绑定本系统活跃人员，请联系管理员在后台绑定。",
    );
  }

  const matchedUsers = db
    .prepare(
      `SELECT u.user_id, u.name, u.department_id, d.name AS department_name,
              u.role_title, u.email, u.status
       FROM org_users u
       LEFT JOIN org_departments d ON d.dept_id = u.department_id
       WHERE lower(trim(u.email)) = ? AND u.status = 'active'`,
    )
    .all(normalizedEmail) as OrgUserRow[];

  if (matchedUsers.length !== 1) {
    throw new CheesesError(
      403,
      "OIDC_ACCOUNT_UNBOUND",
      "该单点登录账号尚未绑定本系统活跃人员，请联系管理员在后台绑定。",
      { details: [{ field: "email", message: normalizedEmail }] },
    );
  }

  const user = matchedUsers[0]!;
  const existingAccount = db
    .prepare(`${SELECT_ACCOUNT_BY_ID_SQL} WHERE a.user_id = ?`)
    .get(user.user_id) as AccountUserRow | undefined;

  if (existingAccount) {
    if (existingAccount.account_status !== "active") {
      throw new CheesesError(
        403,
        "OIDC_ACCOUNT_UNBOUND",
        "该单点登录账号关联的本地账号已停用，请联系管理员处理。",
        { details: [{ field: "email", message: normalizedEmail }] },
      );
    }
    db.prepare("UPDATE accounts SET oidc_subject = ? WHERE account_id = ?").run(
      oidcSubject,
      existingAccount.account_id,
    );
    return toResolvedPrincipal(existingAccount, getStewardDomainIds(user.user_id));
  }

  const accountId = crypto.randomUUID();
  const username = deriveUniqueUsername(db, normalizedEmail, user.user_id);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO accounts (
       account_id, user_id, username, password_hash, oidc_subject, system_role, status, created_at
     ) VALUES (?, ?, ?, '', ?, 'contributor', 'active', ?)`,
  ).run(accountId, user.user_id, username, oidcSubject, now);

  const created = resolveActivePrincipalByAccountId(db, accountId, getStewardDomainIds);
  if (!created) {
    throw new CheesesError(500, "INTERNAL_ERROR", "自动创建单点登录账号失败。");
  }
  return created;
}
