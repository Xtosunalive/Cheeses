import type { KnowledgePack } from "@cheeses/shared";

/**
 * v3.7 W5 组提示与项目限定（自 OriginalComparison 拆出守红线）：
 * - 组提示不得照搬存储占位主题（「同一实践过程的候选关联组」技术语）——以可见成员
 *   共同且可核的原文短语（≥4 字公共连续子串）或可读文名组成可读提示；
 * - 缺显式项目的组显式「可能相关」，不当事实；不外泄隐藏成员任何信息。
 */

/** 组状态展示文案（UI-R24-03：待核对按事件缺口区分「先后不明/说法不同」）。 */
export function groupStatusLabel(pack: KnowledgePack, groupId: string, status: string): string {
  if (status === "valid") return "可查看原句";
  if (status === "stale") return "原文已变化，查看原句";
  const contradictory = pack.events.some(
    (event) =>
      event.group_id === groupId &&
      event.status === "needs_review" &&
      event.status_reason.includes("TIME_CONTRADICTION"),
  );
  return `${contradictory ? "说法不同" : "先后不明"}，查看原句`;
}

/** 可读文名（去目录与 .md 后缀）。 */
export function titleOf(relativePath: string): string {
  const base = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return base.endsWith(".md") ? base.slice(0, -3) : base;
}

/** 公共短语首尾标点清理（避免展示「排练厅打印两张票，」这类尾随标点）。 */
const EDGE_PUNCTUATION_RE = /^[，。、；：！？,.;:!?]+|[，。、；：！？,.;:!?]+$/g;

/** 可见成员共同且可核的原文短语（≥4 字公共连续子串，去首尾标点；无则 null）。 */
function commonPhraseOf(excerpts: readonly string[]): string | null {
  if (excerpts.length === 0) return null;
  const normalize = (text: string) => text.replace(/\s+/g, "");
  const first = normalize(excerpts[0] ?? "");
  let best = "";
  for (let size = Math.min(first.length, 24); size >= 4; size--) {
    for (let start = 0; start + size <= first.length; start++) {
      const candidate = first.slice(start, start + size);
      if (excerpts.every((excerpt) => normalize(excerpt).includes(candidate))) {
        const trimmed = candidate.replace(EDGE_PUNCTUATION_RE, "");
        if (trimmed.length >= 4) {
          best = trimmed;
          break;
        }
      }
    }
    if (best) break;
  }
  return best.length >= 4 ? best : null;
}

/** 组提示头：共同短语/可读文名 + 缺项目显式「可能相关」。 */
export function groupHeadline(group: KnowledgePack["groups"][number]): string {
  const members = group.members;
  const phrase = commonPhraseOf(members.map((member) => member.excerpt));
  const projects = new Set(
    members
      .map((member) => member.project_scope)
      .filter((project) => project != null && project !== ""),
  );
  const allSameProject =
    projects.size === 1 && members.every((member) => (member.project_scope ?? "") !== "");
  const base = phrase
    ? `「${phrase}」`
    : `${titleOf(members[0]?.relative_path ?? "")} 等 ${members.length} 篇`;
  return allSameProject ? base : `${base}（可能相关）`;
}

/** 分析未完成提示（UI-R9-01：未配模型/未允许/失败分别说原因；固定安全文案）。 */
export function analysisHint(status: string, reason: string): string | null {
  if (status === "analyzed") return null;
  if (status === "pending") {
    if (reason.includes("NO_MODEL")) return "尚未配置模型";
    if (reason.includes("OUT_OF_SCOPE") || reason.includes("REALTIME_SCOPE")) {
      return "当前目录未允许 AI 分析";
    }
    return "正在整理";
  }
  if (status === "unauthorized") return "未允许 AI 分析";
  return "原句核对失败";
}
