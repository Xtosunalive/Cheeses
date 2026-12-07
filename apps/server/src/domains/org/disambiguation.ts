import type { OrgUser } from "@cheeses/shared";
import type { OrgDisambiguationContext } from "./types.js";

/**
 * 格式化人员消歧展示标签：`姓名（部门 · 角色）`。
 */
export function formatAuthorDisplayLabel(
  user: Pick<OrgUser, "name" | "department_name" | "role_title">,
): string {
  const metaParts = [user.department_name?.trim(), user.role_title.trim()].filter(
    (part): part is string => Boolean(part && part.length > 0),
  );
  if (metaParts.length === 0) {
    return user.name;
  }
  return `${user.name}（${metaParts.join(" · ")}）`;
}

export interface DisambiguatedOrgCandidate {
  readonly user: OrgUser;
  readonly score: number;
  readonly display_label: string;
}

/**
 * 按姓名/花名与部门/角色上下文对重名人员排序消歧（R5 / AC-R15-02）。
 */
export function disambiguateUsersByName(
  users: readonly OrgUser[],
  queryName: string,
  context?: OrgDisambiguationContext,
): DisambiguatedOrgCandidate[] {
  const normalized = queryName.trim().toLowerCase();
  if (!normalized) {
    return [];
  }
  const candidates: DisambiguatedOrgCandidate[] = [];
  for (const user of users) {
    if (user.status !== "active") continue;
    const exactName = user.name.trim().toLowerCase() === normalized;
    const exactAlias = user.aliases.some((a) => a.trim().toLowerCase() === normalized);
    if (!exactName && !exactAlias) continue;

    let score = exactName ? 10 : 8;
    if (context?.department_id && user.department_id === context.department_id) {
      score += 5;
    } else if (
      context?.department_name &&
      user.department_name?.trim().toLowerCase() === context.department_name.trim().toLowerCase()
    ) {
      score += 4;
    }
    if (
      context?.role_title &&
      user.role_title.trim().toLowerCase() === context.role_title.trim().toLowerCase()
    ) {
      score += 3;
    }
    candidates.push({
      user,
      score,
      display_label: formatAuthorDisplayLabel(user),
    });
  }
  return candidates.sort(
    (a, b) => b.score - a.score || a.user.user_id.localeCompare(b.user.user_id),
  );
}
