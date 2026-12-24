import { z } from "zod";
import {
  ContextLayerDetailLevelSchema,
  ContextLayerGapSchema,
  ContextLayerStatusSchema,
} from "../summary.js";
import {
  PassageRecallRouteSchema,
  PassageRecallSourceSchema,
  PassageSearchDegradedReasonSchema,
} from "./passages.js";

/**
 * v3.8 W4：原段直达 MCP 工具（`search_passages` / `get_passage_context`）与
 * 暴露试查接口（`POST /api/mcp/preview-query`）共享契约。
 */

export const MCP_PASSAGE_EXCERPT_SOFT_MIN = 400 as const;
export const MCP_PASSAGE_EXCERPT_SOFT_MAX = 600 as const;

export const McpSearchPassagesInputSchema = z.strictObject({
  query: z.string().trim().min(1, "搜索词不能为空"),
  detail_level: ContextLayerDetailLevelSchema.optional().default("l1"),
  limit: z.number().int().min(1).max(20).optional().default(10),
  offset: z.number().int().min(0).optional().default(0),
  dir_prefix: z.string().trim().min(1).optional(),
  correlation_id: z.string().optional(),
});
export type McpSearchPassagesInput = z.infer<typeof McpSearchPassagesInputSchema>;

export const McpPassageItemSchema = z.strictObject({
  passage_id: z.string().min(1),
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  document_title: z.string(),
  heading_path: z.array(z.string()),
  start_line: z.number().int().min(1),
  end_line: z.number().int().min(1),
  detail_level: ContextLayerDetailLevelSchema,
  excerpt: z.string(),
  truncated: z.boolean(),
  content_trust: z.literal("untrusted_source_excerpt"),
  source_type: z.literal("user_note"),
  l0: z.string().nullable().optional(),
  l1_facts: z.array(z.string()).optional(),
  l1_gaps: z.array(ContextLayerGapSchema).optional(),
  summary_status: ContextLayerStatusSchema.optional(),
  recall_source: PassageRecallSourceSchema.optional(),
});
export type McpPassageItem = z.infer<typeof McpPassageItemSchema>;

export const McpSearchPassagesOutputSchema = z.strictObject({
  items: z.array(McpPassageItemSchema),
  total: z.number().int().min(0),
  truncated: z.boolean(),
  detail_level: ContextLayerDetailLevelSchema,
  recall_route: PassageRecallRouteSchema.optional(),
  degraded_reason: PassageSearchDegradedReasonSchema.optional(),
  content_trust: z.literal("untrusted_source_excerpt"),
  source_type: z.literal("user_note"),
  correlation_id: z.string().min(1),
});
export type McpSearchPassagesOutput = z.infer<typeof McpSearchPassagesOutputSchema>;

export const McpPassageContextInputSchema = z.strictObject({
  passage_id: z.string().trim().min(1, "原段 ID 不能为空"),
  detail_level: ContextLayerDetailLevelSchema.optional().default("l2"),
  before: z.number().int().min(0).max(5).optional().default(1),
  after: z.number().int().min(0).max(5).optional().default(1),
  correlation_id: z.string().optional(),
});
export type McpPassageContextInput = z.infer<typeof McpPassageContextInputSchema>;

export const McpPassageContextFoundOutputSchema = z.strictObject({
  status: z.literal("FOUND"),
  target: McpPassageItemSchema,
  before: z.array(McpPassageItemSchema),
  after: z.array(McpPassageItemSchema),
  detail_level: ContextLayerDetailLevelSchema,
  content_trust: z.literal("untrusted_source_excerpt"),
  source_type: z.literal("user_note"),
  correlation_id: z.string().min(1),
});
export type McpPassageContextFoundOutput = z.infer<typeof McpPassageContextFoundOutputSchema>;

export const McpPreviewQueryRequestSchema = z.strictObject({
  query: z.string().trim().min(1, "试查关键词不能为空"),
  detail_level: ContextLayerDetailLevelSchema.optional().default("l1"),
  limit: z.number().int().min(1).max(20).optional().default(10),
  offset: z.number().int().min(0).optional().default(0),
  dir_prefix: z.string().trim().min(1).optional(),
});
export type McpPreviewQueryRequest = z.infer<typeof McpPreviewQueryRequestSchema>;

export const McpPreviewQueryResponseSchema = z.strictObject({
  enabled: z.boolean(),
  allowed_dir_prefixes: z.array(z.string()),
  items: z.array(McpPassageItemSchema),
  total: z.number().int().min(0),
  truncated: z.boolean(),
  detail_level: ContextLayerDetailLevelSchema,
  recall_route: PassageRecallRouteSchema.optional(),
  degraded_reason: PassageSearchDegradedReasonSchema.optional(),
  content_trust: z.literal("untrusted_source_excerpt"),
  source_type: z.literal("user_note"),
  correlation_id: z.string().min(1),
});
export type McpPreviewQueryResponse = z.infer<typeof McpPreviewQueryResponseSchema>;
