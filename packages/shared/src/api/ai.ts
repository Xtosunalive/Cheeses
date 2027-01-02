import { z } from "zod";
import {
  AiModelSlotSchema,
  AiModelsConfigViewSchema,
  type AiTask,
  AiTaskSchema,
} from "../ai-models.js";
import { AiRunStatusSchema } from "../ai-proposals.js";

/**
 * AI 引擎接口契约（契约 07 §2.2「1.0 新」，仅 LocalOwner；AI/PII 严禁写真身）。
 * M9：discovery/run、wiki/draft（生成与放弃）、ai-preferences、ai-models（ADR-058）在本期挂载；
 * MCP 相关路径一律不在本期注册（M10）。
 */

// --- GET /api/ai/status（脱敏槽位状态 + 页面配置视图 + 上次编译 + 待扫描授权笔记数） ---

export const AiLastRunSummarySchema = z.strictObject({
  run_id: z.string().min(1),
  task_type: AiTaskSchema,
  status: AiRunStatusSchema,
  started_at: z.string().min(1),
});
export type AiLastRunSummary = z.infer<typeof AiLastRunSummarySchema>;

export const AiStatusResponseSchema = z.strictObject({
  models: z.array(AiModelSlotSchema),
  ai_models_config: AiModelsConfigViewSchema.optional(),
  last_run: AiLastRunSummarySchema.nullable(),
  pending_delta_docs_count: z.number().int().min(0),
  /** 与当前文档、原段或隐私策略不一致的旧摘要覆盖文档数。 */
  stale_summary_docs_count: z.number().int().min(0).optional(),
  /** ADR-083：三态水位中因 PII 策略 `skip_document` 跳过且当前策略未变的文档数（不占待扫描计数）。 */
  pii_skipped_docs_count: z.number().int().min(0).optional(),
  authorized_docs_count: z.number().int().min(0).optional(),
  /** v3.10 W2：对话模型与向量模型各自的实际出网通道分类（唯一由服务端 core/policy 产出，前端按并集判定）。 */
  chat_egress: z.enum(["local_loopback", "cloud_api"]).optional(),
  embedding_egress: z.enum(["local_loopback", "cloud_api"]).optional(),
  /** v3.10 W2：由服务端根据 Embedding 槽位是否启用派生（已启用即为 true）。 */
  embedding_index_enabled: z.boolean().optional(),
  /** v3.8 W2：vectors.sqlite 持久隔离的坏段数量（同一 passage_hash 不重复外发）。 */
  embedding_isolated_count: z.number().int().min(0).optional(),
  /** v3.8 W2：最近一次后台向量化整体错误摘要（无错误为 null）。 */
  embedding_last_error: z.string().nullable().optional(),
  /** v3.8 W5：当前生效向量模型（或全库）已落库向量条数。 */
  embedding_indexed_count: z.number().int().min(0).optional(),
  /** v3.8 W5：后台增量向量同步是否正在执行中。 */
  embedding_syncing: z.boolean().optional(),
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

// --- GET /api/ai/models/probe-local（v3.16 AC-R9-18 / ADR-136：仅 Owner 硬编码回环探测） ---

export const LocalModelProbeItemSchema = z.strictObject({
  provider: z.enum(["ollama", "lmstudio"]),
  base_url: z.string().min(1),
  model: z.string().min(1),
  kind: z.enum(["chat", "embedding"]),
  size_bytes: z.number().int().min(0).optional(),
  recommended: z.boolean().optional(),
});
export type LocalModelProbeItem = z.infer<typeof LocalModelProbeItemSchema>;

export const LocalModelProbeResponseSchema = z.strictObject({
  probed_at: z.string().min(1),
  providers: z.array(
    z.strictObject({
      provider: z.enum(["ollama", "lmstudio"]),
      base_url: z.string().min(1),
      reachable: z.boolean(),
    }),
  ),
  models: z.array(LocalModelProbeItemSchema),
});
export type LocalModelProbeResponse = z.infer<typeof LocalModelProbeResponseSchema>;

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
  // v2.1 M19（ARE CORRELATION / ADR-099，契约 07 §2.5）：按关联 ID 串联查询一次操作触发的多条流水。
  correlation_id: z.string().min(1).max(128).optional(),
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
  /** v2.1 M19：贯穿 HTTP / MCP / 后台任务的关联 ID（仅 ai 来源条目携带）。 */
  correlation_id: z.string().min(1).optional(),
});
export type AuditLogItem = z.infer<typeof AuditLogItemSchema>;

export const AuditLogsResponseSchema = z.strictObject({
  items: z.array(AuditLogItemSchema),
  total: z.number().int().min(0),
  retention_days: z.number().int().min(1),
});
export type AuditLogsResponse = z.infer<typeof AuditLogsResponseSchema>;

// --- GET /api/audit/entries?limit=（正式写操作哈希审计链的分级只读视图） ---

export type AuditEntriesQuery = {
  limit?: number;
};

export type AuditOperationEntry = {
  seq: number;
  actor_user_id: string;
  actor_role: string;
  action_id: string;
  risk_tier: "L1" | "L2" | "L3";
  target_ref: string;
  outcome: string;
  detail_summary: string;
  created_at: string;
};

export type AuditEntriesResponse = {
  items: AuditOperationEntry[];
  total: number;
  scope: "owner_all" | "steward_domains" | "actor_only";
};

/** 统一流水查询在存储层的过滤入参（Actor-Server 路由 → 查询通道）。 */
export interface AuditLogsFilter {
  readonly limit: number;
  readonly category: Exclude<AuditLogCategoryFilter, "all"> | "all";
  /** v2.1 M19（契约 07 §2.5）：按关联 ID 过滤（仅作用于 ai_audit_logs 来源）。 */
  readonly correlation_id?: string;
}
