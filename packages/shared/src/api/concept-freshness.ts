import { z } from "zod";

/**
 * v3.11（ADR-133 / AC-R6-06 / AC-R10-17）：概念来源证据确定性鲜度三态。
 * - `fresh`：原文档存在且引用行内容与存档一致（前端正常概念零噪声，不展示状态角标）；
 * - `source_changed`：原文档存在但内容哈希或引用行内容已变更（琥珀点）；
 * - `source_deleted`：原文档已删除或不可达（红点）。
 */
export const EvidenceFreshnessStatusSchema = z.enum(["fresh", "source_changed", "source_deleted"]);
export type EvidenceFreshnessStatus = z.infer<typeof EvidenceFreshnessStatusSchema>;

/** 概念总览与同步结果共用待核对口径，按卡计数。 */
export function isOutdatedCard(card: { readonly freshness?: EvidenceFreshnessStatus }): boolean {
  return card.freshness === "source_changed" || card.freshness === "source_deleted";
}

/**
 * v3.11（ADR-133 / UI-R6-03）：单条来源证据的新旧原文对照投影（纯只读计算，零新表）。
 */
export const EvidenceDriftDiffSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string(),
  locator: z.string().min(1),
  status: EvidenceFreshnessStatusSchema,
  stored_excerpt: z.string(),
  current_excerpt: z.string().nullable(),
  current_locator: z.string().min(1).nullable(),
  current_content_hash: z.string().min(1).nullable(),
});
export type EvidenceDriftDiff = z.infer<typeof EvidenceDriftDiffSchema>;

/**
 * v3.11（ADR-133 / UI-R6-03）：单条来源证据基线同步请求（`POST /api/concepts/:id/evidence/refresh`）。
 * 归属 L1 低风险确定性基线同步，经 `CommandService.runExclusive` 串行落盘并校验
 * `expected_file_sha256` 乐观并发锁；`source_deleted` 与越权/排除文档一律拒收。
 */
export const RefreshConceptEvidenceRequestSchema = z.strictObject({
  document_id: z.string().min(1),
  locator: z.string().min(1),
  new_locator: z.string().min(1).optional(),
  expected_file_sha256: z.string().min(1),
  expected_source_content_hash: z.string().min(1),
});
export type RefreshConceptEvidenceRequest = z.infer<typeof RefreshConceptEvidenceRequestSchema>;
