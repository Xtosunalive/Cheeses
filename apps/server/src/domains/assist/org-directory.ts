import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { readOrgUserDirectory } from "../ai/index.js";

/**
 * 组织目录只读标签的域内薄封装（Rule 5a：assist 经 ai 门面取 `readOrgUserDirectory`）：
 * 每次扫描构建一次目录快照，为去重 / 建图端点解析 `姓名（部门 · 角色）` 消歧标签。
 * 只读（仅 SELECT org_users），严禁进入任何 LLM 提示词或审计正文（ai 桥同源红线）。
 */
export type OrgDirectory = ReturnType<typeof readOrgUserDirectory>;

export function buildOrgDirectory(collab: CollabSqliteEngine): OrgDirectory {
  return readOrgUserDirectory(collab);
}
