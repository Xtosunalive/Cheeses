import { z } from "zod";
import { MAX_KEY_POINTS, MAX_SUMMARY_LENGTH } from "../constants.js";
import {
  CertificationSchema,
  ConceptSchema,
  DocumentSyncStatusSchema,
  EvidenceSchema,
  FormatErrorSchema,
  FormatStatusSchema,
  LifecycleSchema,
  PendingConceptSchema,
  PropertiesSchema,
  RelationSchema,
} from "../entities.js";
import { EvidenceDriftDiffSchema, EvidenceFreshnessStatusSchema } from "./concept-freshness.js";

const SummaryInputSchema = z
  .string()
  .trim()
  .min(1, "简介不能为空")
  .refine((val) => Array.from(val).length <= MAX_SUMMARY_LENGTH, {
    message: `简介不能超过 ${MAX_SUMMARY_LENGTH} 字`,
  });

const KeyPointsInputSchema = z
  .array(z.string().trim().min(1, "要点内容不能为空"))
  .max(MAX_KEY_POINTS, `最多填写 ${MAX_KEY_POINTS} 条要点`);

// --- Shared sub-schemas for concept read views ---

export const EvidenceWithStatusSchema = EvidenceSchema.extend({
  /** 非本人文档脱敏时可为空串（ADR-094：他人材料不暴露路径且不可原文跳读）。 */
  relative_path: z.string(),
  source_exists: z.boolean(),
  source_status: DocumentSyncStatusSchema.optional(),
  document_title: z.string().optional(),
  can_open_source: z.boolean().optional(),
  /** v3.11（ADR-133）：确定性来源鲜度状态与漂移对照。 */
  freshness: EvidenceFreshnessStatusSchema.optional(),
  /** v3.14（ADR-134）：读时内容寻址解析出的最新行号定位（旧 locator 保留作初始位置提示）。 */
  resolved_locator: z.string().optional(),
  drift_diff: EvidenceDriftDiffSchema.optional(),
});
export type EvidenceWithStatus = z.infer<typeof EvidenceWithStatusSchema>;

const EvidenceDocumentGroupSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string(),
  document_title: z.string().optional(),
  can_open_source: z.boolean().optional(),
  source_exists: z.boolean(),
  source_status: DocumentSyncStatusSchema.optional(),
  items: z.array(EvidenceWithStatusSchema),
});
export type EvidenceDocumentGroup = z.infer<typeof EvidenceDocumentGroupSchema>;

const DuplicateConceptNoticeSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  summary: z.string(),
  match_type: z.enum(["name", "alias"]),
  // v2.0 M18（R18 / 剧本 21 ②）：撞名消歧锚点 id（owner=候选作者/certified 为 null，
  // created_by=确认人），供前端联表 org/users 展示「姓名（部门 · 角色）」，零组织数据复制。
  owner_user_id: z.string().min(1).nullable().optional(),
  created_by_user_id: z.string().min(1).nullable().optional(),
});
export type DuplicateConceptNotice = z.infer<typeof DuplicateConceptNoticeSchema>;

const DuplicateWarningSchema = z.strictObject({
  existing_concepts: z.array(DuplicateConceptNoticeSchema).min(1),
});
export type DuplicateWarning = z.infer<typeof DuplicateWarningSchema>;

export const ConceptRelationViewSchema = RelationSchema.extend({
  direction: z.enum(["outgoing", "incoming"]),
  peer_id: z.string(),
  peer_name: z.string(),
  relation_display_name: z.string(),
});
export type ConceptRelationView = z.infer<typeof ConceptRelationViewSchema>;

// --- Write requests / responses ---

const EvidenceRefSchema = z.strictObject({
  document_id: z.string().min(1),
  locator: z.string().min(1),
  excerpt: z.string().min(1),
});
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

/**
 * v3.0 M24（VAL-13）：可选概念类型 key 入参（契约 06 §一.2）。省略/null = 未分类；
 * 非空 key 是否已注册由写侧 `validateConceptTypeKey`（VAL-13）拦截 422。
 */
export const ConceptTypeInputSchema = z.string().trim().min(1).max(32).nullable().optional();
export type ConceptTypeInput = z.infer<typeof ConceptTypeInputSchema>;

// POST /api/concepts/confirm
export const ConfirmConceptRequestSchema = z.strictObject({
  pending_key: z.string().trim().min(1),
  name: z.string().trim().min(1, "概念名不能为空"),
  // v3.0 M24（VAL-13）：可选概念类型 key（省略/null = 未分类；未注册 key 写侧 422）。
  type: ConceptTypeInputSchema,
  aliases: z.array(z.string().trim().min(1)).optional().default([]),
  summary: SummaryInputSchema,
  key_points: KeyPointsInputSchema,
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  properties: PropertiesSchema.optional().default({}),
  evidence: z.array(EvidenceSchema).min(1, "确认概念至少需要保留一条来源证据").optional(),
  domain_ids: z.array(z.string().min(1)).min(1).optional(),
  allow_duplicate_name: z.boolean().optional(),
});
export type ConfirmConceptRequest = z.infer<typeof ConfirmConceptRequestSchema>;

// POST /api/concepts/pending（v1.4 M14b：划词 1 击暂存 / 速收模式，仅写 SQLite）
export const StashPendingConceptRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "概念名称不能为空").max(80, "概念名称不能超过 80 字"),
  evidence: EvidenceSchema,
});
export type StashPendingConceptRequest = z.infer<typeof StashPendingConceptRequestSchema>;

export const StashPendingConceptResponseSchema = z.strictObject({
  status: z.enum(["created", "appended", "matched_certified"]),
  pending: PendingConceptSchema.optional(),
  matched_concepts: z.array(DuplicateConceptNoticeSchema).optional(),
});
export type StashPendingConceptResponse = z.infer<typeof StashPendingConceptResponseSchema>;

// POST /api/concepts/batch-confirm & POST /api/concepts/batch-reject（v1.4 M14c 准确率门禁后解锁）
export const BatchPendingKeysRequestSchema = z.strictObject({
  pending_keys: z
    .array(z.string().trim().min(1))
    .min(1, "至少选择 1 个待确认概念")
    .max(50, "单次批量处理最多 50 个待确认概念"),
});
export type BatchPendingKeysRequest = z.infer<typeof BatchPendingKeysRequestSchema>;

const BatchSkippedItemSchema = z.strictObject({
  pending_key: z.string().min(1),
  reason: z.string().min(1),
});

export const BatchConfirmConceptsResponseSchema = z.strictObject({
  confirmed: z.array(
    z.strictObject({
      pending_key: z.string().min(1),
      concept_id: z.string().min(1),
      name: z.string().min(1),
    }),
  ),
  skipped: z.array(BatchSkippedItemSchema),
  ontology_version: z.number().int().min(1),
});
export type BatchConfirmConceptsResponse = z.infer<typeof BatchConfirmConceptsResponseSchema>;

export const BatchRejectConceptsResponseSchema = z.strictObject({
  rejected_keys: z.array(z.string().min(1)),
  skipped: z.array(BatchSkippedItemSchema),
});
export type BatchRejectConceptsResponse = z.infer<typeof BatchRejectConceptsResponseSchema>;

// POST /api/concepts/reject
export const RejectConceptRequestSchema = z.strictObject({
  pending_key: z.string().trim().min(1),
});
export type RejectConceptRequest = z.infer<typeof RejectConceptRequestSchema>;

export const RejectConceptResponseSchema = z.strictObject({
  rejected: z.literal(true),
});
export type RejectConceptResponse = z.infer<typeof RejectConceptResponseSchema>;

// POST /api/concepts（v3.16 W2：允许未带或带占位 content_hash 的证据入参，服务端按 document_id 权威覆写当前哈希）
const createConceptEvidenceInput = EvidenceSchema.extend({
  content_hash: z.string().optional().default(""),
});

export const CreateConceptRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "概念名不能为空"),
  type: ConceptTypeInputSchema,
  aliases: z.array(z.string().trim().min(1)).optional().default([]),
  summary: SummaryInputSchema,
  key_points: KeyPointsInputSchema,
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  properties: PropertiesSchema.optional().default({}),
  evidence: z.array(createConceptEvidenceInput).optional(),
  domain_ids: z.array(z.string().min(1)).min(1).optional(),
  allow_duplicate_name: z.boolean().optional(),
});
export type CreateConceptRequest = z.infer<typeof CreateConceptRequestSchema>;

// PATCH /api/concepts/:id
// Strictly forbids free_body_markdown or any unrecognized fields (zod v4 strictObject)
export const UpdateConceptRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "概念名不能为空"),
  type: ConceptTypeInputSchema,
  aliases: z.array(z.string().trim().min(1)).optional(),
  summary: SummaryInputSchema,
  key_points: KeyPointsInputSchema,
  tags: z.array(z.string().trim().min(1)).optional(),
  domain_ids: z.array(z.string().min(1)).min(1).optional(),
  properties: PropertiesSchema.optional(),
  append_evidence: EvidenceSchema.optional(),
  remove_evidence: z.array(EvidenceRefSchema).min(1).optional(),
  expected_file_sha256: z.string().min(1),
  allow_duplicate_name: z.boolean().optional(),
});
export type UpdateConceptRequest = z.infer<typeof UpdateConceptRequestSchema>;

export const ConceptWriteResponseSchema = z.strictObject({
  concept: ConceptSchema,
  file_sha256: z.string().min(1),
  ontology_version: z.number().int().min(1),
  duplicate_warning: DuplicateWarningSchema.optional(),
});
export type ConceptWriteResponse = z.infer<typeof ConceptWriteResponseSchema>;

// --- Read-only query requests / responses ---

// GET /api/concepts
export const ConceptStatusFilterSchema = z.enum(["all", "pending", "certified", "invalid"]);
export type ConceptStatusFilter = z.infer<typeof ConceptStatusFilterSchema>;

const ConceptGroupBySchema = z.enum(["domain", "dir", "file"]);
export type ConceptGroupBy = z.infer<typeof ConceptGroupBySchema>;

/**
 * M12（契约 06 §5.5 / ADR-068 ⑩）：组卡头路由直达目标，由服务端投影一次性解析，
 * 前端零查表零猜测。候选组（`建议归入：<域名>` / `未归域`）、「独立概念（无来源文档）」特殊组与
 * 解析失败（文档已删 / 改名）不产 `jump`（字段缺省）。
 */
export const ConceptGroupJumpSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("domain"), domain_id: z.string().min(1) }),
  z.strictObject({ kind: z.literal("dir"), dir_prefix: z.string() }),
  z.strictObject({ kind: z.literal("file"), doc_id: z.string().min(1) }),
]);
export type ConceptGroupJump = z.infer<typeof ConceptGroupJumpSchema>;

export const ListConceptsQuerySchema = z.strictObject({
  status: ConceptStatusFilterSchema.optional().default("all"),
  tag: z.string().optional(),
  domain_id: z.string().optional(),
  group_by: ConceptGroupBySchema.optional().default("domain"),
  q: z.string().optional(),
});
export type ListConceptsQuery = z.infer<typeof ListConceptsQuerySchema>;

export const ConceptCardSchema = z.strictObject({
  id: z.string(),
  pending_key: z.string().optional(),
  domain_ids: z.array(z.string()).optional(),
  name: z.string(),
  aliases: z.array(z.string()),
  summary: z.string(),
  key_points_preview: z.array(z.string()),
  tags: z.array(z.string()),
  certification: CertificationSchema,
  format_status: FormatStatusSchema,
  format_error: FormatErrorSchema.optional(),
  note_path: z.string(),
  /** v3.0 M24（VAL-13）：概念类型 key（省略 = 未分类）。 */
  type: z.string().min(1).optional(),
  /** v3.1 M25（ADR-104）：生命周期（启用中/已退役），供概念库生命周期分组维度成员归组；省略视同「启用中」。 */
  lifecycle: LifecycleSchema.optional(),
  /** v3.0 M24（契约 06 §一.2）：更新时间——优先 `concept_revisions/activity_events` 最近时间，无协作记录回落文件 `mtime`。 */
  updated_at: z.string().min(1).optional(),
  properties_count: z.number().int().min(0),
  relations_count: z.number().int().min(0),
  evidence_count: z.number().int().min(0),
  evidence_doc_count: z.number().int().min(0).optional(),
  // M12（契约 06 §5.5）：去重后的来源证据路径（活路径优先），供小卡就地展开的路径行。
  evidence_paths: z.array(z.string()).optional(),
  first_evidence_excerpt: z.string().optional(),
  first_evidence_path: z.string().optional(),
  /**
   * v3.14（ADR-134 / UI-R5-01）：首条证据的读时有效行号与初始位置，由服务端沿鲜度投影
   * 统一解析（无权 / 排除 / 未锚定时缺省，前端不自行猜测）。`first_evidence_locator`
   * 为概念文件里的初始位置，`first_evidence_resolved_locator` 仅在唯一锚定到新行号时出现。
   */
  first_evidence_locator: z.string().optional(),
  first_evidence_resolved_locator: z.string().optional(),
  has_drifted_source: z.boolean().optional(),
  /** v3.11（ADR-133）：已确认概念来源鲜度三态（仅异常态前端亮琥珀/红点，正常零噪声）。 */
  freshness: EvidenceFreshnessStatusSchema.optional(),
  pii_tagged: z.boolean().optional(),
  /** v1.4（ADR-085 / M14c）：待确认候选草稿是否已满足 VAL-03，供列表多选禁选直判。 */
  ready_to_confirm: z.boolean().optional(),
  /**
   * v2.0（ADR-095）：待确认候选的建议知识域 = 可见来源文档 `resolved_domain_ids` 去默认域、
   * 按知识域注册序（读取时推导，不落库、不经模型）；空数组即「未归域」。
   */
  suggested_domain_ids: z.array(z.string()).optional(),
  // v2.0 M18（R18 / ADR-094）：候选归属作者用户 ID（无主为 null），供前端联表消歧展示。
  owner_user_id: z.string().min(1).nullable().optional(),
});
export type ConceptCard = z.infer<typeof ConceptCardSchema>;

export const ConceptGroupSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  count: z.number().int().min(0),
  items: z.array(ConceptCardSchema),
  jump: ConceptGroupJumpSchema.optional(),
  /** v2.0（ADR-095）：仅「建议归入：<域名>」候选组携带（取组键对应的知识域）。 */
  suggested_domain_id: z.string().optional(),
});
export type ConceptGroup = z.infer<typeof ConceptGroupSchema>;

export const ListConceptsResponseSchema = z.strictObject({
  items: z.array(ConceptCardSchema),
  // M12（ADR-068 ②）：groups 必有（弃平铺收 3 分组视角，默认 domain）。
  groups: z.array(ConceptGroupSchema),
  counts: z.strictObject({
    all: z.number().int().min(0),
    pending: z.number().int().min(0),
    certified: z.number().int().min(0),
    invalid: z.number().int().min(0),
  }),
  tags: z.array(z.string()),
  // Existing free-property keys for AutoComplete completion (M4 Agent-Server fills from stage 2).
  known_property_keys: z.array(z.string()).optional(),
});
export type ListConceptsResponse = z.infer<typeof ListConceptsResponseSchema>;

// GET /api/concepts/:id（M9 契约 07 §2.2；M18 附同义归并候选与双端作者标注候选关系）
export const ConceptDetailResponseSchema = z.strictObject({
  concept: ConceptSchema,
  file_sha256: z.string(),
  free_body_markdown: z.string(),
  relations: z.array(ConceptRelationViewSchema),
  evidence: z.array(EvidenceWithStatusSchema),
  evidence_by_document: z.array(EvidenceDocumentGroupSchema).optional(),
  format_error: FormatErrorSchema.optional(),
  all_sources_removed: z.boolean(),
  /** v3.11（ADR-133）：概念聚合来源鲜度三态。 */
  freshness: EvidenceFreshnessStatusSchema.optional(),
  updated_at: z.string().min(1).optional(),
  pii_tagged: z.boolean().optional(),
});
export type ConceptDetailResponse = z.infer<typeof ConceptDetailResponseSchema>;

// GET /api/concepts/pending/:pending_key
export const PendingConceptDetailResponseSchema = z.strictObject({
  pending_key: z.string(),
  name: z.string(),
  certification: z.literal("pending"),
  evidence: z.array(EvidenceWithStatusSchema),
  evidence_by_document: z.array(EvidenceDocumentGroupSchema).optional(),
  pii_tagged: z.boolean().optional(),
  /** M9：LLM 候选简介草稿（确认表单预填参考）。 */
  draft_summary: z.string().optional(),
  /** v1.4（ADR-085）：LLM 阶段 1 要点草稿（确认表单与浮卡预填）。 */
  draft_key_points: z.array(z.string()).optional(),
  /** 同义归并采纳后并入主词的次词别名（确认表单 aliases 预填）。 */
  suggested_aliases: z.array(z.string()).optional(),
  /** M9：LLM 候选的自由属性建议草稿。 */
  draft_properties: PropertiesSchema.optional(),
  /** v1.4：草稿是否已满足 VAL-03（简介非空、要点 0–5 条、出处 ≥1 条），供浮卡与批量确认直判。 */
  ready_to_confirm: z.boolean().optional(),
  /** v2.0（ADR-095）：建议知识域（确认表单「所属知识域」预填；读取时推导，空数组即「未归域」）。 */
  suggested_domain_ids: z.array(z.string()).optional(),
  /** v2.0 M18（R18 / ADR-094）：候选归属作者用户 ID（无主为 null），仅供消歧联表。 */
  owner_user_id: z.string().min(1).nullable().optional(),
});
export type PendingConceptDetailResponse = z.infer<typeof PendingConceptDetailResponseSchema>;
