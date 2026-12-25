import { z } from "zod";

/**
 * v3.8 W3（ADR-122 / ADR-128）：L0/L1/L2 只读分层投影与增量摘要后台队列共享契约。
 * 纯 Schema 与类型定义（零 I/O），供 server、web、MCP 共享。
 */

export const CONTEXT_LAYER_STATUSES = [
  "ready",
  "not_generated",
  "generating",
  "failed",
  "no_match",
  "unauthorized",
] as const;

export const ContextLayerStatusSchema = z.enum(CONTEXT_LAYER_STATUSES);
export type ContextLayerStatus = z.infer<typeof ContextLayerStatusSchema>;

export const ContextLayerDetailLevelSchema = z.enum(["l0", "l1", "l2"]);
export type ContextLayerDetailLevel = z.infer<typeof ContextLayerDetailLevelSchema>;

export const ContextLayerCitationSchema = z.strictObject({
  document_id: z.string(),
  relative_path: z.string(),
  start_line: z.number().int().min(1),
  end_line: z.number().int().min(1),
  passage_hash: z.string(),
});
export type ContextLayerCitation = z.infer<typeof ContextLayerCitationSchema>;

export const ContextLayerGapSchema = z.strictObject({
  kind: z.enum(["stale", "needs_review", "conflict", "missing_order", "source_changed"]),
  summary: z.string(),
  citations: z.array(ContextLayerCitationSchema).default([]),
});
export type ContextLayerGap = z.infer<typeof ContextLayerGapSchema>;

export const ContextLayerSummarySchema = z.strictObject({
  passage_id: z.string(),
  document_id: z.string().nullable(),
  relative_path: z.string().nullable(),
  start_line: z.number().int().nullable(),
  end_line: z.number().int().nullable(),
  content_hash: z.string().nullable(),
  passage_hash: z.string().nullable(),
  status: ContextLayerStatusSchema,
  l0: z.string().nullable(),
  l1_facts: z.array(z.string()).default([]),
  l1_gaps: z.array(ContextLayerGapSchema).default([]),
  l2_excerpt: z.string().nullable().optional(),
  citations: z.array(ContextLayerCitationSchema).default([]),
  model_id: z.string().nullable().optional(),
  prompt_ver: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  retryable: z.boolean().optional(),
});
export type ContextLayerSummary = z.infer<typeof ContextLayerSummarySchema>;

export const PassageSummaryQuerySchema = z.strictObject({
  detail_level: ContextLayerDetailLevelSchema.optional().default("l1"),
});
export type PassageSummaryQuery = z.infer<typeof PassageSummaryQuerySchema>;

/** 后台增量摘要生成持续许可记录（比照 EvidenceOrganizeConsentSchema / ADR-122）。 */
export const SummaryConsentSchema = z.strictObject({
  enabled: z.boolean(),
  destination: z.enum(["local_loopback", "cloud_api"]),
  endpoint: z.string().min(1),
  model_digest: z.string().min(1),
  granted_at: z.string().min(1),
  generation: z.number().int().min(1),
  epoch: z.number().int().min(0),
  granted_by: z.string().min(1),
  granted_account: z.string().min(1),
  local_dir_prefixes: z.array(z.string()).default([]),
  cloud_dir_prefixes: z.array(z.string()).default([]),
  cloud_doc_ids: z.array(z.string()).default([]),
});
export type SummaryConsent = z.infer<typeof SummaryConsentSchema>;

export const SummaryConsentViewSchema = z.strictObject({
  enabled: z.boolean(),
  destination: z.enum(["local_loopback", "cloud_api"]).nullable(),
  endpoint: z.string().nullable(),
  model_digest: z.string().nullable(),
  granted_at: z.string().nullable(),
  local_dir_prefixes: z.array(z.string()),
  cloud_dir_prefixes: z.array(z.string()),
  cloud_doc_ids: z.array(z.string()),
  model_configured: z.boolean(),
  active_destination: z.enum(["local_loopback", "cloud_api"]).nullable(),
  active_model: z.string().nullable(),
  invalidation_reason: z.string().nullable(),
});
export type SummaryConsentView = z.infer<typeof SummaryConsentViewSchema>;

export const EnableSummaryConsentRequestSchema = z.strictObject({
  local_dir_prefixes: z.array(z.string()).optional(),
});
export type EnableSummaryConsentRequest = z.infer<typeof EnableSummaryConsentRequestSchema>;

export const SummaryJobStateSchema = z.enum([
  "idle",
  "running",
  "interrupted",
  "completed",
  "failed",
]);
export type SummaryJobState = z.infer<typeof SummaryJobStateSchema>;

/** 增量摘要队列状态（ADR-128）。 */
export const SummaryQueueStatusSchema = z.strictObject({
  enabled: z.boolean(),
  state: SummaryJobStateSchema,
  active_job_id: z.string().nullable(),
  total_count: z.number().int().min(0),
  processed_count: z.number().int().min(0),
  failed_count: z.number().int().min(0),
  interrupted_count: z.number().int().min(0),
  last_error: z.string().nullable(),
  can_resume: z.boolean(),
  can_retry: z.boolean(),
  updated_at: z.string().nullable(),
  current_relative_path: z.string().nullable().optional(),
});
export type SummaryQueueStatus = z.infer<typeof SummaryQueueStatusSchema>;

export const TriggerSummaryQueueRequestSchema = z.strictObject({
  document_ids: z.array(z.string().min(1)).optional(),
  force_retry_failed: z.boolean().optional(),
});
export type TriggerSummaryQueueRequest = z.infer<typeof TriggerSummaryQueueRequestSchema>;

export const TriggerSummaryQueueResponseSchema = z.strictObject({
  accepted: z.boolean(),
  job_id: z.string().nullable(),
  state: SummaryJobStateSchema,
  reason: z.string().nullable(),
});
export type TriggerSummaryQueueResponse = z.infer<typeof TriggerSummaryQueueResponseSchema>;
