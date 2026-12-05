import type { ConceptCard, ConceptGroupBy, FormatError } from "@cheeses/shared";

/**
 * 概念小卡 / 弹窗卡 / 紧凑行三类展示面的纯格式化助手（ADR-068 ④）：
 * 只对服务端已投影好的 `ConceptCard` 字段做展示格式化，零聚合零查表零猜测。
 */

export function resolveConceptCardKey(card: ConceptCard): string {
  return card.certification === "pending" ? `pending-${card.pending_key ?? card.id}` : card.id;
}

/** 去重后的来源证据路径（`evidence_paths` 缺省时回落首条证据路径）。 */
function evidencePathsOf(card: ConceptCard): string[] {
  if (card.evidence_paths && card.evidence_paths.length > 0) return card.evidence_paths;
  return card.first_evidence_path ? [card.first_evidence_path] : [];
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

function uniqueInOrder(values: readonly string[]): string[] {
  return Array.from(new Set(values));
}

/**
 * 就地展开的路径行（按当前视角推导，契约 07 §三.8）：
 * - 知识域 / 文件视角 → 来源目录列表；
 * - 目录视角 → 来源文件列表。
 */
export function pathLineForGroupBy(groupBy: ConceptGroupBy, card: ConceptCard): string[] {
  const paths = evidencePathsOf(card);
  if (groupBy === "dir") return uniqueInOrder(paths);
  return uniqueInOrder(paths.map(parentDirOf).filter(Boolean));
}

/** 格式异常行内容（小卡展开区 / 弹窗卡行 3 / 紧凑行尾共用，纯展示格式化）。 */
export function formatConceptError(error: FormatError): string {
  const parts = [error.file];
  if (error.line) parts.push(`L${error.line}`);
  const prefix = parts.join(" ");
  const field = error.field ? `（字段：${error.field}）` : "";
  return `${prefix}${field}：${error.message}`;
}

/** 待确认摘录行内容（保留「出自 <路径> 摘录：」口径）。 */
export function formatPendingExcerpt(card: ConceptCard): string {
  const prefix = card.first_evidence_path
    ? `出自 ${card.first_evidence_path} 摘录：`
    : "来源摘录：";
  return card.first_evidence_excerpt
    ? `${prefix}「${card.first_evidence_excerpt}」`
    : `${prefix}待补齐简介与要点`;
}
