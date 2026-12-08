import { z } from "zod";

/**
 * v3.0 M22 异步批量发现作业与块级派生缓存共享契约（`VAL-16` / `AC-R9-11~13` / `EC-21~22`）：
 * 全部仅驻留 `.cheeses/index.sqlite` 派生层，绝不污染真身与 Git。
 */

/** 进程内块级 LLM 并发硬上限（契约 06 §三.4）。 */
export const DISCOVERY_CHUNK_CONCURRENCY = 2 as const;

/** 单篇文档运行期瞬时故障自动重试次数上限（方案 1B：上限 2 次，总计最多尝试 3 次）。 */
export const DISCOVERY_DOC_MAX_AUTO_RETRIES = 2 as const;

/** `prompt_ver` 专用 SHA-256 前缀长度（契约 06 §一：12 位，与 16 位 PII/模型指纹分工不混用）。 */
export const DISCOVERY_PROMPT_VER_LENGTH = 12 as const;

export const DiscoveryJobStatusSchema = z.enum(["running", "completed", "failed", "interrupted"]);
export type DiscoveryJobStatus = z.infer<typeof DiscoveryJobStatusSchema>;

export const DiscoveryJobPhaseSchema = z.enum([
  "scanning",
  "grounding",
  "extracting",
  "clustering",
  "committing",
]);
export type DiscoveryJobPhase = z.infer<typeof DiscoveryJobPhaseSchema>;

export const DiscoveryJobDocErrorSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  reason: z.string().min(1),
  failed_at: z.string().min(1),
  attempts: z.number().int().min(1).default(1),
});
export type DiscoveryJobDocError = z.infer<typeof DiscoveryJobDocErrorSchema>;

export const DiscoveryJobSchema = z.strictObject({
  job_id: z.string().min(1),
  /** 终态回写 `ai_runs` 历史审计时关联的 run_id（运行中为 null）。 */
  run_id: z.string().min(1).nullable().default(null),
  scope: z.enum(["document", "incremental_authorized"]),
  document_id: z.string().min(1).nullable().default(null),
  status: DiscoveryJobStatusSchema,
  phase: DiscoveryJobPhaseSchema,
  total_docs: z.number().int().min(0),
  /** 仅在单篇文档批次提交落库后递增（AC-R9-11）。 */
  committed_docs: z.number().int().min(0),
  failed_docs: z.number().int().min(0),
  cached_chunks: z.number().int().min(0).default(0),
  total_chunks: z.number().int().min(0).default(0),
  pending_concepts_added: z.number().int().min(0).default(0),
  clusters_added: z.number().int().min(0).default(0),
  pending_relations_added: z.number().int().min(0).default(0),
  pii_redacted_count: z.number().int().min(0).default(0),
  pii_skipped_count: z.number().int().min(0).default(0),
  filtered_hallucination_count: z.number().int().min(0).default(0),
  incomplete_batches: z.number().int().min(0).default(0),
  /** JSON 列 `doc_errors_json` 的解析形态。 */
  doc_errors: z.array(DiscoveryJobDocErrorSchema).default([]),
  error_message: z.string().nullable().default(null),
  started_at: z.string().min(1),
  updated_at: z.string().min(1),
  finished_at: z.string().nullable().default(null),
});
export type DiscoveryJob = z.infer<typeof DiscoveryJobSchema>;

export const DiscoveryChunkCacheKeySchema = z.strictObject({
  doc_hash: z.string().min(1),
  chunk_index: z.number().int().min(0),
  model_id: z.string().min(1),
  prompt_ver: z.string().length(DISCOVERY_PROMPT_VER_LENGTH),
});
export type DiscoveryChunkCacheKey = z.infer<typeof DiscoveryChunkCacheKeySchema>;

export const DiscoveryChunkCacheEntrySchema = DiscoveryChunkCacheKeySchema.extend({
  payload_json: z.string().min(2),
  created_at: z.string().min(1),
});
export type DiscoveryChunkCacheEntry = z.infer<typeof DiscoveryChunkCacheEntrySchema>;
