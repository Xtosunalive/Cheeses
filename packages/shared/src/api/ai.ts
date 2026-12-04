import { z } from "zod";
import {
  AiModelSlotSchema,
  type AiPreferences,
  AiPreferencesSchema,
  type AiTask,
  AiTaskSchema,
} from "../ai-models.js";
import { AiRunStatusSchema } from "../ai-proposals.js";

/**
 * AI 引擎接口契约（契约 07 §2.2「1.0 新」，仅 LocalOwner；AI/PII 严禁写真身）。
 * M9 的 discovery/run、wiki/draft 路由路径一律不在本期 API_PATHS 注册。
 */

// --- GET /api/ai/status（.env 脱敏槽位状态 + 上次发现 + 待处理授权变更数 + ai_preferences） ---

export const AiLastRunSummarySchema = z.strictObject({
  run_id: z.string().min(1),
  task_type: AiTaskSchema,
  status: AiRunStatusSchema,
  started_at: z.string().min(1),
});
export type AiLastRunSummary = z.infer<typeof AiLastRunSummarySchema>;

export const AiStatusResponseSchema = z.strictObject({
  models: z.array(AiModelSlotSchema),
  last_run: AiLastRunSummarySchema.nullable(),
  pending_delta_docs_count: z.number().int().min(0),
  ai_preferences: AiPreferencesSchema,
});
export type AiStatusResponse = z.infer<typeof AiStatusResponseSchema>;

// --- POST /api/ai/models/test（实测单任务连通性，绝不静默回落） ---

export const TestAiModelRequestSchema = z.strictObject({
  task: AiTaskSchema,
});
export type TestAiModelRequest = z.infer<typeof TestAiModelRequestSchema>;

export const TestAiModelResponseSchema = z.strictObject({
  ok: z.boolean(),
  provider: z.string(),
  model: z.string(),
  latency_ms: z.number().int().min(0),
  error: z.string().optional(),
});
export type TestAiModelResponse = z.infer<typeof TestAiModelResponseSchema>;

// --- GET /api/audit/logs?limit=&category=（统一文件同步 + AI/PII/MCP 流水，不含原文正文） ---

export const AuditLogCategoryFilterSchema = z.enum([
  "all",
  "sync",
  "llm_call",
  "pii_event",
  "mcp_query",
]);
export type AuditLogCategoryFilter = z.infer<typeof AuditLogCategoryFilterSchema>;

export const AuditLogsQuerySchema = z.strictObject({
  limit: z.coerce
    .number()
    .int()
    .min(1, "limit 不能小于 1")
    .max(200, "limit 不能大于 200")
    .optional()
    .default(50),
  category: AuditLogCategoryFilterSchema.optional().default("all"),
});
export type AuditLogsQuery = z.infer<typeof AuditLogsQuerySchema>;

/** 统一流水条目：`source="sync"` 来自 sync_logs，`source="ai"` 来自 ai_audit_logs。 */
export const AuditLogItemSchema = z.strictObject({
  source: z.enum(["sync", "ai"]),
  id: z.number().int().min(0),
  category: z.enum(["sync", "llm_call", "pii_event", "mcp_query"]),
  /** sync 为触发方式（boot/watcher/...），AI 为操作（discovery/clustering/wiki/MCP 工具名）。 */
  operation: z.string().min(1),
  actor: z.enum(["LocalOwner", "AIConsumer"]).optional(),
  provider: z.string(),
  status: z.string().min(1),
  summary: z.string(),
  created_at: z.string().min(1),
  duration_ms: z.number().int().min(0),
});
export type AuditLogItem = z.infer<typeof AuditLogItemSchema>;

export const AuditLogsResponseSchema = z.strictObject({
  items: z.array(AuditLogItemSchema),
  total: z.number().int().min(0),
  retention_days: z.number().int().min(1),
});
export type AuditLogsResponse = z.infer<typeof AuditLogsResponseSchema>;

/** 统一流水查询在存储层的过滤入参（Actor-Server 路由 → 查询通道）。 */
export interface AuditLogsFilter {
  readonly limit: number;
  readonly category: Exclude<AuditLogCategoryFilter, "all"> | "all";
}
