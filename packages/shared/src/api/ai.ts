import { z } from "zod";
import {
  AiModelSlotSchema,
  AiModelsConfigViewSchema,
  type AiPreferences,
  AiPreferencesSchema,
  type AiTask,
  AiTaskSchema,
} from "../ai-models.js";
import { AiRunStatusSchema } from "../ai-proposals.js";
import { DiscoveryJobSchema } from "../discovery-jobs.js";

/**
 * AI 引擎接口契约（契约 07 §2.2「1.0 新」，仅 LocalOwner；AI/PII 严禁写真身）。
 * M9：discovery/run、wiki/draft（生成与放弃）、ai-preferences、ai-models（ADR-058）在本期挂载；
 * MCP 相关路径一律不在本期注册（M10）。
 */

// --- GET /api/ai/status（脱敏槽位状态 + 页面配置视图 + 上次编译 + 待扫描授权笔记数 + ai_preferences） ---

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
  /** ADR-083：三态水位中因 PII 策略 `skip_document` 跳过且当前策略未变的文档数（不占待扫描计数）。 */
  pii_skipped_docs_count: z.number().int().min(0).optional(),
  authorized_docs_count: z.number().int().min(0).optional(),
  /** ADR-083：当前发现模型槽位的实际出网通道分类（唯一由服务端 core/policy 产出，前端零重复判定）。 */
  discovery_egress: z.enum(["local_loopback", "cloud_api"]).optional(),
  ai_preferences: AiPreferencesSchema,
  /** 只读内置系统规则（供设置页折叠查看，单源真身来自服务端 prompt-fence）。 */
  builtin_prompts: z
    .strictObject({
      discovery: z.string(),
      wiki: z.string(),
    })
    .optional(),
});
export type AiStatusResponse = z.infer<typeof AiStatusResponseSchema>;

// --- POST /api/ai/discovery/run（M9 契约 07 §2.2：按需两阶段发现，仅写 .cheeses/index.sqlite） ---

export const DiscoveryRunScopeSchema = z.enum(["document", "incremental_authorized"]);
export type DiscoveryRunScope = z.infer<typeof DiscoveryRunScopeSchema>;

export const DiscoveryRunRequestSchema = z.strictObject({
  scope: DiscoveryRunScopeSchema,
  /** `scope="document"` 时必填；其余范围忽略。 */
  document_id: z.string().min(1).optional(),
  /** true 时忽略 `(document_id, content_hash, pii_policy_hash)` 增量水位，强制全量重跑。 */
  force: z.boolean().optional(),
  /**
   * v1.3（ADR-073）：云端模型命中 `ai_processing` 范围外时的就地单次确认——仅放行当次
   * 执行并记入 `ai_audit_logs`，绝不改写 `ontology.yaml#access_policy`（AC-R13-06）。
   */
  one_time_consent: z.boolean().optional(),
});
export type DiscoveryRunRequest = z.infer<typeof DiscoveryRunRequestSchema>;

export const DiscoveryRunResponseSchema = z.strictObject({
  run_id: z.string().min(1),
  status: AiRunStatusSchema,
  processed_docs: z.number().int().min(0),
  pending_concepts_added: z.number().int().min(0),
  clusters_added: z.number().int().min(0),
  pending_relations_added: z.number().int().min(0),
  pii_redacted_count: z.number().int().min(0),
  pii_skipped_count: z.number().int().min(0),
  filtered_hallucination_count: z.number().int().min(0),
  /**
   * v2.0 M18（ADR-093 / 契约 07 §4.2「AI 输出健壮化扩展」）：本次运行中「正常未闭合经补齐
   * 重过硬门」与「截断缩量重试后仍截断被诚实作废」的批次总数（非负整数）。缺省语义为 0
   * （完全健康的运行）；非零时前端改弹警告、`status="failed"` 时弹错误，绝不静默。
   * optional 兼容既有响应构造方（发现管线在 Wave 2 补齐产出），消费侧按「缺省即 0」处理。
   */
  incomplete_batches: z.number().int().min(0).optional(),
});
export type DiscoveryRunResponse = z.infer<typeof DiscoveryRunResponseSchema>;

// --- POST /api/ai/discovery/jobs & GET /api/ai/discovery/jobs[/:job_id]（v3.0 M22 / VAL-16） ---

export type StartDiscoveryJobRequest = DiscoveryRunRequest;

export const DiscoveryJobResponseSchema = z.strictObject({
  job: DiscoveryJobSchema,
});
export type DiscoveryJobResponse = z.infer<typeof DiscoveryJobResponseSchema>;

export const LatestDiscoveryJobResponseSchema = z.strictObject({
  job: DiscoveryJobSchema.nullable(),
});
export type LatestDiscoveryJobResponse = z.infer<typeof LatestDiscoveryJobResponseSchema>;

// --- POST /api/ai/wiki/draft（M9 契约 07 §2.2：为已确认概念生成只读预览草稿，磁盘零改动） ---

export const WikiDraftRequestSchema = z.strictObject({
  concept_id: z.string().min(1),
  /**
   * v1.3（ADR-073）：云端模型范围外的就地单次确认（`ai.interactive` 门禁）——仅放行当次
   * 起草并记审计，绝不改写 `ontology.yaml#access_policy`（AC-R13-06）。
   */
  one_time_consent: z.boolean().optional(),
});
export type WikiDraftRequest = z.infer<typeof WikiDraftRequestSchema>;

export const WikiDraftResponseSchema = z.strictObject({
  draft_id: z.string().min(1),
  draft_markdown: z.string().min(1),
  draft_sha256: z.string().min(1),
  base_file_sha256: z.string().min(1),
  /** 原自由正文为空默认 `fill`，非空默认 `append`。 */
  suggested_mode: z.enum(["fill", "append"]),
});
export type WikiDraftResponse = z.infer<typeof WikiDraftResponseSchema>;

// --- DELETE /api/ai/wiki/draft/:concept_id（放弃并删除未落盘草稿，仅改 SQLite） ---

export const WikiDraftDiscardResponseSchema = z.strictObject({
  discarded: z.literal(true),
});
export type WikiDraftDiscardResponse = z.infer<typeof WikiDraftDiscardResponseSchema>;

// --- PATCH /api/settings/ai-preferences（M9 契约 07 §2.1：原子更新 ontology.yaml#ai_preferences） ---

export const UpdateAiPreferencesRequestSchema = z.strictObject({
  enable_synonym_clustering: z.boolean().optional(),
  enable_relation_candidates: z.boolean().optional(),
  /** 可选自定义发现提示词前缀（覆盖发现偏好；纯文本，最长 500 字）。 */
  discovery_prompt_prefix: z.string().max(500).optional(),
  /** 可选自定义 Wiki 综述风格前缀。 */
  wiki_prompt_prefix: z.string().max(500).optional(),
});
export type UpdateAiPreferencesRequest = z.infer<typeof UpdateAiPreferencesRequestSchema>;

export const UpdateAiPreferencesResponseSchema = z.strictObject({
  ai_preferences: AiPreferencesSchema,
});
export type UpdateAiPreferencesResponse = z.infer<typeof UpdateAiPreferencesResponseSchema>;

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

/** 统一流水查询在存储层的过滤入参（Actor-Server 路由 → 查询通道）。 */
export interface AuditLogsFilter {
  readonly limit: number;
  readonly category: Exclude<AuditLogCategoryFilter, "all"> | "all";
  /** v2.1 M19（契约 07 §2.5）：按关联 ID 过滤（仅作用于 ai_audit_logs 来源）。 */
  readonly correlation_id?: string;
}
