import { z } from "zod";
import { ConceptSchema, PendingConceptSchema } from "../entities.js";

/**
 * M9：LLM Wiki 正文落盘与同义归并组采纳契约（契约 07 §2.1，VAL-08 双指纹 CAS）。
 * v3.0 M24 自 `api/concepts.ts` 拆出独立模块（单文件 ≤ 400 行红线，AGENTS §3）；
 * 经 `api/index.ts` 桶导出，`@cheeses/shared` 消费路径零变化。
 */

// --- M9：LLM Wiki 正文落盘（契约 07 §2.1 `POST /api/concepts/:id/wiki-apply`，VAL-08 双指纹 CAS） ---

export const WikiApplyRequestSchema = z.strictObject({
  draft_id: z.string().min(1),
  /** 提交内容的草稿指纹（含用户微调后的最终文本）。 */
  draft_sha256: z.string().min(1),
  /** 草稿生成时的概念页磁盘指纹（CAS 基准）。 */
  base_file_sha256: z.string().min(1),
  mode: z.enum(["fill", "append"]),
  /** 用户微调后的最终正文；缺省沿用草稿原文（此时必须与 draft_sha256 一致）。 */
  edited_markdown: z.string().min(1).optional(),
});
export type WikiApplyRequest = z.infer<typeof WikiApplyRequestSchema>;

// --- M9：同义归并组采纳 / 拆开（契约 07 §2.1 `POST /api/concepts/clusters/:cluster_id/accept|split`） ---

export const ClusterAcceptRequestSchema = z.strictObject({
  mode: z.enum(["merge_pending", "attach_certified"]),
  /** `merge_pending` 时可显式指定主词 pending_key（缺省用集群登记的主词）。 */
  primary_key: z.string().min(1).optional(),
  /** `attach_certified` 时必传：既有概念页磁盘指纹（CAS 防 409）。 */
  expected_file_sha256: z.string().min(1).optional(),
});
export type ClusterAcceptRequest = z.infer<typeof ClusterAcceptRequestSchema>;

/**
 * 采纳结果：`merge_pending` 返回合并后的 pending 候选（次词并入 `aliases + evidence[]`，
 * 仅改 SQLite）；`attach_certified` 返回追加别名/出处后的已确认概念 + 新 `file_sha256`
 * （单文件原子写，`ontology_version +1`）。
 */
export const ClusterAcceptResponseSchema = z.strictObject({
  merged_pending: PendingConceptSchema.optional(),
  concept: ConceptSchema.optional(),
  file_sha256: z.string().optional(),
  ontology_version: z.number().int().min(1).optional(),
});
export type ClusterAcceptResponse = z.infer<typeof ClusterAcceptResponseSchema>;

export const ClusterSplitResponseSchema = z.strictObject({
  split: z.literal(true),
});
export type ClusterSplitResponse = z.infer<typeof ClusterSplitResponseSchema>;
