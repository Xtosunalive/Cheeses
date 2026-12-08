import { z } from "zod";
import { AiTaskSchema } from "./ai-models.js";
import { EvidenceSchema, PendingConceptOriginSchema } from "./entities.js";

/**
 * 本机派生 AI 提案与可过期审计契约（契约 06 §5.2，ADR-050 / ADR-052）：
 * 全部仅驻留 `.cheeses/index.sqlite`，绝不污染 `ontology/` / `concepts/` 与 Git。
 * TS 类型统一使用解析后的形态（JSON 列 ↔ 数组/记录字段的映射在各注释中标明）。
 */

// --- pending_concepts 扩列（契约 06 §5.1：统一承载 AST 双链与 LLM 发现候选） ---

export { PendingConceptOriginSchema };
export type { PendingConceptOrigin } from "./entities.js";

export const PendingConceptRowSchema = z.strictObject({
  pending_key: z.string().min(1),
  origin: PendingConceptOriginSchema,
  /** LLM 发现时关联 `ai_runs.run_id`；wikilink 候选为空串。 */
  run_id: z.string().default(""),
  name: z.string().min(1),
  normalized_name: z.string().min(1),
  draft_summary: z.string().default(""),
  /** JSON 列 `draft_key_points_json` 的解析形态（v1.4 ADR-085）。 */
  draft_key_points: z.array(z.string().min(1)).default([]),
  /** JSON 列 `draft_properties_json` 的解析形态。 */
  draft_properties: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  owner_user_id: z.string().min(1).nullable().optional(),
  /** JSON 列 `evidence_json` 的解析形态。 */
  evidence: z.array(EvidenceSchema).min(1),
  discovered_at: z.string().min(1),
});
export type PendingConceptRow = z.infer<typeof PendingConceptRowSchema>;

// --- ai_runs ---

export const AiRunStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "blocked_auth",
  "skipped_pii",
]);
export type AiRunStatus = z.infer<typeof AiRunStatusSchema>;

export const AiRunSchema = z.strictObject({
  run_id: z.string().min(1),
  idempotency_key: z.string().min(1),
  task_type: AiTaskSchema,
  status: AiRunStatusSchema,
  /** JSON 列 `scope_doc_ids_json`。 */
  scope_doc_ids: z.array(z.string()).default([]),
  /** JSON 列 `doc_hashes_json`：`{ [document_id]: content_hash }` 支撑增量判定。 */
  doc_hashes: z.record(z.string(), z.string()).default({}),
  pii_redacted_count: z.number().int().min(0).default(0),
  pii_skipped_count: z.number().int().min(0).default(0),
  filtered_hallucination_count: z.number().int().min(0).default(0),
  error_message: z.string().nullable().default(null),
  /** v3.0 M22：终态回写历史审计时关联的异步作业 job_id（同步触发/旧记录为 null）。 */
  job_id: z.string().min(1).nullable().optional(),
  started_at: z.string().min(1),
  finished_at: z.string().nullable().default(null),
});
export type AiRun = z.infer<typeof AiRunSchema>;

// --- synonym_clusters（阶段 2 同义词归并建议） ---

export const SynonymClusterTargetModeSchema = z.enum(["merge_pending", "attach_certified"]);
export type SynonymClusterTargetMode = z.infer<typeof SynonymClusterTargetModeSchema>;

export const SynonymClusterSchema = z.strictObject({
  cluster_id: z.string().min(1),
  run_id: z.string().min(1),
  target_mode: SynonymClusterTargetModeSchema,
  /** `merge_pending` 时为 pending_key，`attach_certified` 时为已确认 concept_id。 */
  primary_key: z.string().min(1),
  /** JSON 列 `member_pending_keys_json`：被归并的 pending_key 数组。 */
  member_pending_keys: z.array(z.string().min(1)).min(1),
  rationale: z.string().default(""),
  created_at: z.string().min(1),
});
export type SynonymCluster = z.infer<typeof SynonymClusterSchema>;

/** 概念详情 Tab 2「术语」跨人/同人同义归并候选脱敏视图（M18 / 契约 07 §4.1，零他人私有路径）。 */
export const ConceptSynonymClusterViewSchema = z.strictObject({
  cluster_id: z.string().min(1),
  target_mode: z.literal("attach_certified"),
  primary_key: z.string().min(1),
  member_names: z.array(z.string().min(1)).min(1),
  rationale: z.string(),
  author_user_ids: z.array(z.string().min(1)),
  cross_author: z.boolean(),
  proposal_id: z.string().min(1).nullable().optional(),
  created_at: z.string().min(1),
});
export type ConceptSynonymClusterView = z.infer<typeof ConceptSynonymClusterViewSchema>;

// --- pending_relations（AI 待确认候选关系；图谱主画布 0 渲染） ---

export const PendingRelationRefKindSchema = z.enum(["concept", "pending"]);
export type PendingRelationRefKind = z.infer<typeof PendingRelationRefKindSchema>;

export const PendingRelationSchema = z.strictObject({
  pending_rel_id: z.string().min(1),
  run_id: z.string().min(1),
  source_ref_kind: PendingRelationRefKindSchema,
  /** concept_id 或 pending_key。 */
  source_ref: z.string().min(1),
  source_name: z.string().min(1),
  target_ref_kind: PendingRelationRefKindSchema,
  target_ref: z.string().min(1),
  target_name: z.string().min(1),
  /** 须已注册且 `ai_candidate: true`（VAL-08 硬门）。 */
  relation_type: z.string().min(1),
  rationale: z.string().min(1),
  /** JSON 列 `evidence_json`。 */
  evidence: z.array(EvidenceSchema).default([]),
  /**
   * v2.0 M18（R18 / 剧本 21 ②）：候选关系归属作者与双端端点作者用户 ID（无主为 null）——
   * 供前端按 `姓名（部门 · 角色）` 客户端联表 `GET /api/org/users` 消歧，仅 id、零组织数据复制。
   */
  owner_user_id: z.string().min(1).nullable().optional(),
  source_author_user_id: z.string().min(1).nullable().optional(),
  target_author_user_id: z.string().min(1).nullable().optional(),
  created_at: z.string().min(1),
});
export type PendingRelation = z.infer<typeof PendingRelationSchema>;

// --- wiki_drafts（LLM Wiki 概念页正文预览草稿，含 CAS 双指纹） ---

export const WikiDraftModeSchema = z.enum(["fill", "append"]);
export type WikiDraftMode = z.infer<typeof WikiDraftModeSchema>;

export const WikiDraftSchema = z.strictObject({
  draft_id: z.string().min(1),
  /** 同一概念仅保留最新一份待审草稿（UNIQUE）。 */
  concept_id: z.string().min(1),
  run_id: z.string().min(1),
  draft_markdown: z.string().min(1),
  draft_sha256: z.string().min(1),
  base_file_sha256: z.string().min(1),
  suggested_mode: WikiDraftModeSchema,
  created_at: z.string().min(1),
});
export type WikiDraft = z.infer<typeof WikiDraftSchema>;

// --- ai_audit_logs（OTel GenAI 字段约定，默认不记正文，按保留天数自动清理） ---

export const AiAuditCategorySchema = z.enum(["llm_call", "pii_event", "mcp_query"]);
export type AiAuditCategory = z.infer<typeof AiAuditCategorySchema>;

export const AiAuditActorSchema = z.enum(["LocalOwner", "AIConsumer"]);
export type AiAuditActor = z.infer<typeof AiAuditActorSchema>;

export const AiAuditStatusSchema = z.enum(["ok", "blocked", "skipped", "error"]);
export type AiAuditStatus = z.infer<typeof AiAuditStatusSchema>;

export const AiAuditLogSchema = z.strictObject({
  id: z.number().int().min(0),
  category: AiAuditCategorySchema,
  /** `'discovery' | 'clustering' | 'wiki'` 或 MCP 工具名。 */
  operation: z.string().min(1),
  actor: AiAuditActorSchema,
  /** 脱敏端点主机或 'mcp_stdio' / 'mcp_http'。 */
  provider: z.string().default(""),
  request_model: z.string().default(""),
  response_model: z.string().default(""),
  input_tokens: z.number().int().min(0).nullable().default(null),
  output_tokens: z.number().int().min(0).nullable().default(null),
  finish_reason: z.string().default(""),
  status: AiAuditStatusSchema,
  /** JSON 列 `ref_ids_json`：仅记 document_id / concept_id 引用，严禁存正文。 */
  ref_ids: z.array(z.string()).default([]),
  /** 脱敏摘要（如「自动脱敏 2 处」）。 */
  detail_summary: z.string().default(""),
  duration_ms: z.number().int().min(0).default(0),
  // v2.1 M19（ARE CORRELATION / ADR-099，契约 07 §2.5）：贯穿 HTTP / MCP / 后台任务的关联 ID。
  correlation_id: z.string().default(""),
  created_at: z.string().min(1),
});
export type AiAuditLog = z.infer<typeof AiAuditLogSchema>;

/** 写入 `ai_audit_logs` 前的入参形态（id / created_at 由存储层补齐；`correlation_id` 可选，
 * 缺省时由存储层回退当前关联上下文——v2.1 契约 `07 §2.5`）。 */
export const NewAiAuditLogSchema = AiAuditLogSchema.omit({ id: true, created_at: true }).extend({
  correlation_id: z.string().optional(),
});
export type NewAiAuditLog = z.infer<typeof NewAiAuditLogSchema>;
