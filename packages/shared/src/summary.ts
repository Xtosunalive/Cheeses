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

export const GeneratePassageSummaryRequestSchema = z.strictObject({
  detail_level: ContextLayerDetailLevelSchema.optional().default("l1"),
  force: z.boolean().optional().default(false),
});
export type GeneratePassageSummaryRequest = z.infer<typeof GeneratePassageSummaryRequestSchema>;

export const GenerateDocumentSummaryAtLineRequestSchema = z.strictObject({
  line: z.coerce.number().int().min(1),
  force: z.boolean().optional().default(false),
});
export type GenerateDocumentSummaryAtLineRequest = z.infer<
  typeof GenerateDocumentSummaryAtLineRequestSchema
>;
