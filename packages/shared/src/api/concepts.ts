import { z } from "zod";
import {
  ConceptSynonymClusterViewSchema,
  PendingRelationSchema,
  SynonymClusterSchema,
} from "../ai-proposals.js";
import { MAX_KEY_POINTS, MAX_SUMMARY_LENGTH } from "../constants.js";
import {
  CertificationSchema,
  ConceptSchema,
  DocumentSyncStatusSchema,
  EvidenceSchema,
  FormatErrorSchema,
  FormatStatusSchema,
  PendingConceptSchema,
  PropertiesSchema,
  RelationSchema,
} from "../entities.js";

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

// POST /api/concepts/confirm
export const ConfirmConceptRequestSchema = z.strictObject({
  pending_key: z.string().trim().min(1),
  name: z.string().trim().min(1, "概念名不能为空"),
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

// POST /api/concepts
export const CreateConceptRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "概念名不能为空"),
  aliases: z.array(z.string().trim().min(1)).optional().default([]),
  summary: SummaryInputSchema,
  key_points: KeyPointsInputSchema,
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  properties: PropertiesSchema.optional().default({}),
  evidence: z.array(EvidenceSchema).optional(),
  domain_ids: z.array(z.string().min(1)).min(1).optional(),
  allow_duplicate_name: z.boolean().optional(),
});
export type CreateConceptRequest = z.infer<typeof CreateConceptRequestSchema>;

// PATCH /api/concepts/:id
// Strictly forbids free_body_markdown or any unrecognized fields (zod v4 strictObject)
export const UpdateConceptRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "概念名不能为空"),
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
  properties_count: z.number().int().min(0),
  relations_count: z.number().int().min(0),
  evidence_count: z.number().int().min(0),
  evidence_doc_count: z.number().int().min(0).optional(),
  // M12（契约 06 §5.5）：去重后的来源证据路径（活路径优先），供小卡就地展开的路径行。
  evidence_paths: z.array(z.string()).optional(),
  first_evidence_excerpt: z.string().optional(),
  first_evidence_path: z.string().optional(),
  has_drifted_source: z.boolean().optional(),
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
  // M9（契约 07 §2.2）：待确认页签的同义归并建议折叠组（仅 status=pending 且存在建议时非空）。
  clusters: z.array(SynonymClusterSchema).optional(),
});
export type ListConceptsResponse = z.infer<typeof ListConceptsResponseSchema>;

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

// --- M9：AI 待确认候选关系审核（契约 07 §2.1 `POST /api/relations/pending/:id/confirm|reject`） ---

export const PendingRelationConfirmRequestSchema = z.strictObject({
  /** 缺省沿用候选登记的成立依据；传入时覆盖（VAL-03 非空）。 */
  rationale: z.string().trim().min(1).optional(),
  /** 缺省沿用候选登记的关系类型；传入时覆盖（须已注册且 `ai_candidate: true`）。 */
  relation_type: z.string().min(1).optional(),
  /** v1.4（ADR-087）：为 true 时在单次 Command 队列任务内先预校验并联动确认缺失的 pending 端点。 */
  cascade_confirm_endpoints: z.boolean().optional(),
});
export type PendingRelationConfirmRequest = z.infer<typeof PendingRelationConfirmRequestSchema>;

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
  pii_tagged: z.boolean().optional(),
  synonym_clusters: z.array(ConceptSynonymClusterViewSchema).optional(),
  pending_relations: z.array(PendingRelationSchema).optional(),
  wiki_draft: z
    .strictObject({
      draft_id: z.string().min(1),
      draft_markdown: z.string().min(1),
      draft_sha256: z.string().min(1),
      base_file_sha256: z.string().min(1),
      suggested_mode: z.enum(["fill", "append"]),
      created_at: z.string().min(1),
    })
    .optional(),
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
