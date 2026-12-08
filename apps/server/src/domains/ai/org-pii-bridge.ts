import type { OrgUser } from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { formatAuthorDisplayLabel } from "../org/index.js";

/**
 * OrgUser（department + role_title）只读桥接（v2.0 M18 / R18 / AC-R18-01）：
 * - 为跨人同义归并出处标注、候选/关系的作者部门消歧提供 `姓名（部门 · 角色）` 解析
 *   （复用 `domains/org/disambiguation.ts#formatAuthorDisplayLabel` 同一语义，零人物
 *   软模板填表——查无此人 / 无部门角色时如实返回原名或 null）；
 * - **PII 词源红线**：本桥仅供展示与治理出处标注消费（组织主数据对 Steward/Owner 的
 *   既有可见面），严禁进入任何 LLM 提示词或审计正文（architecture 守卫由
 *   `m18-cross-user-growth.test.ts` 静态断言 prompt-fence / llm-call / 审计器零 import）；
 * - 只读：仅 `SELECT org_users`（与 `domains/org` 同一 schema 面），零写权。
 */

/** 桥接目录行（org_users 只读投影；仅消歧所需最小字段，零联系方式等敏感列）。 */
interface OrgDirectoryUser {
  readonly user_id: string;
  readonly name: string;
  readonly department_name: string | null;
  readonly role_title: string;
  readonly status: "active" | "disabled";
}

export interface OrgUserDirectory {
  readonly users: readonly OrgDirectoryUser[];
  findByUserId(userId: string): OrgDirectoryUser | null;
  /** `姓名（部门 · 角色）` 展示标签；查无此人返回 null（绝不编造）。 */
  displayLabelOf(userId: string | null | undefined): string | null;
}

interface OrgDirectoryRow {
  user_id: string;
  name: string;
  department_name: string | null;
  role_title: string;
  status: string;
}

/** 只读装载组织目录（跨人出处标注与消歧展示用；绝不出现在 LLM 出域链路）。 */
export function readOrgUserDirectory(collab: CollabSqliteEngine): OrgUserDirectory {
  const rows = collab.db
    .prepare(
      `SELECT u.user_id, u.name, d.name AS department_name, u.role_title, u.status
       FROM org_users u
       LEFT JOIN org_departments d ON d.dept_id = u.department_id
       ORDER BY u.name ASC, u.user_id ASC`,
    )
    .all() as OrgDirectoryRow[];
  const users: OrgDirectoryUser[] = rows.map((row) => ({
    user_id: row.user_id,
    name: row.name,
    department_name: row.department_name ?? null,
    role_title: row.role_title ?? "",
    status: row.status === "disabled" ? "disabled" : "active",
  }));
  const byId = new Map(users.map((user) => [user.user_id, user]));
  return {
    users,
    findByUserId: (userId) => byId.get(userId) ?? null,
    displayLabelOf: (userId) => {
      if (!userId) return null;
      const user = byId.get(userId);
      return user ? formatAuthorDisplayLabel(toOrgUserView(user)) : null;
    },
  };
}

/** 与 `formatAuthorDisplayLabel` 的入参形态对齐（复用同一格式语义，零重复实现）。 */
function toOrgUserView(
  user: OrgDirectoryUser,
): Pick<OrgUser, "name" | "department_name" | "role_title"> {
  return {
    name: user.name,
    ...(user.department_name ? { department_name: user.department_name } : {}),
    role_title: user.role_title,
  };
}
