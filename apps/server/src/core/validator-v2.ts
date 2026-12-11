import { CheesesError, type SharedSystemRole, detectUnsafeRelPathReason } from "@cheeses/shared";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

export {
  normalizeMemberSourceDirPrefix,
  resolveDocumentAuthorFromDirs,
  validateMemberSourceDirs,
} from "./member-source-dirs.js";

/**
 * VAL-11：部门父子关系禁止成环校验。
 */
export function validateNoDepartmentCycle(
  departments: ReadonlyArray<{ readonly dept_id: string; readonly parent_dept_id: string | null }>,
): void {
  const parentMap = new Map<string, string | null>();
  for (const dept of departments) {
    parentMap.set(dept.dept_id, dept.parent_dept_id);
  }
  for (const dept of departments) {
    const visited = new Set<string>([dept.dept_id]);
    let cursor = dept.parent_dept_id;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `部门层级存在循环引用（${dept.dept_id}）。`,
        );
      }
      visited.add(cursor);
      cursor = parentMap.get(cursor) ?? null;
    }
  }
}

/**
 * VAL-11：禁止停用或降级系统内最后一位活跃所有者账号。
 */
export function validateOwnerRetainedOnAccountUpdate(
  collab: CollabSqliteEngine,
  accountId: string,
  nextRole?: SharedSystemRole,
  nextStatus?: "active" | "disabled",
): void {
  const current = collab.db
    .prepare("SELECT system_role, status FROM accounts WHERE account_id = ?")
    .get(accountId) as { system_role: SharedSystemRole; status: string } | undefined;
  if (!current) {
    throw new CheesesError(404, "NOT_FOUND", "目标账号不存在。");
  }
  const willStopBeingActiveOwner =
    current.system_role === "owner" &&
    current.status === "active" &&
    ((nextRole && nextRole !== "owner") || (nextStatus && nextStatus !== "active"));
  if (willStopBeingActiveOwner && collab.countActiveOwners() <= 1) {
    throw new CheesesError(
      409,
      "LAST_OWNER_LOCKED",
      "系统必须至少保留一位活跃的所有者账号，不能停用或降级最后一位所有者。",
    );
  }
}

/**
 * VAL-12：校验 tar 归档条目路径与类型安全（仅放行普通文件与目录，硬拒路径穿越与链接/特殊文件）。
 */
export function validateArchiveEntrySafety(rawPath: string, entryType: string): string {
  if (entryType !== "File" && entryType !== "Directory") {
    throw new CheesesError(
      422,
      "BACKUP_INVALID",
      `备份归档包含非法条目类型（${entryType}），已拒绝恢复。`,
    );
  }
  const unsafeReason = detectUnsafeRelPathReason(rawPath);
  if (unsafeReason !== null) {
    throw new CheesesError(422, "BACKUP_INVALID", `备份归档包含非法路径（${unsafeReason}）。`);
  }
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份归档包含非法绝对路径或空路径。");
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份归档包含路径穿越片段，已拒绝恢复。");
  }
  return normalized;
}
