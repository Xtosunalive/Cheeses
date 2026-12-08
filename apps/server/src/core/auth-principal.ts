import type {
  AuthAccountSummary,
  AuthUserSummary,
  SharedSystemRole,
  UserAuthContext,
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
