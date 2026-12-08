import { z } from "zod";
import { DecisionEntrySchema } from "../entities-governance.js";
import {
  ConceptSchema,
  PendingConceptSchema,
  RelationSchema,
  RelationTypeIdentifierSchema,
} from "../entities.js";
import { ChangeProposalSchema } from "../governance.js";

/**
 * v3.0 M23 确定性建库辅助契约（VAL-14 去重候选 / VAL-15 建图建议与写入前 1 跳预览）。
 * 所有响应投影均为按需只读派生，不建 SQLite 持久表；采纳/忽略一律经 domains/governance + Command。
 */

export const DedupeRefKindSchema = z.enum(["concept", "pending"]);
export type DedupeRefKind = z.infer<typeof DedupeRefKindSchema>;

export const DedupeEvidencePreviewSchema = z.strictObject({
  document_id: z.string().min(1),
  /** ADR-094：他人私有文档脱敏为空字符串，保留 locator 与确认摘录。 */
  relative_path: z.string(),
  locator: z.string().min(1),
  excerpt: z.string(),
});
export type DedupeEvidencePreview = z.infer<typeof DedupeEvidencePreviewSchema>;

export const DedupeRefSchema = z.strictObject({
  ref_kind: DedupeRefKindSchema,
  ref_id: z.string().min(1),
  name: z.string().min(1),
  domain_ids: z.array(z.string().min(1)).default([]),
  domain_names: z.array(z.string().min(1)).default([]),
  aliases: z.array(z.string().min(1)).default([]),
  summary: z.string().default(""),
  owner_user_id: z.string().min(1).nullable().optional(),
  /** 组织目录消歧标签：`姓名（部门 · 角色）` */
  author_label: z.string().min(1).nullable().optional(),
  evidence_count: z.number().int().min(0).default(0),
  evidence_preview: z.array(DedupeEvidencePreviewSchema).default([]),
});
export type DedupeRef = z.infer<typeof DedupeRefSchema>;

/**
 * v3.1 M25（ADR-104 / VAL-17）增 `alias_glossary` 档：`ontology.yaml#alias_glossary[]`
 * 召回桥接的彼此尚未互写 `aliases` 的概念/候选对；桥接对按 `exact_norm` 同级强信号处理
 * （无表项的短英文歧义词仍标 `ambiguous=true` 禁批量合并），采纳语义复用既有归并链路。
 */
export const DedupeMatchReasonSchema = z.enum(["exact_norm", "fts_neighbor", "alias_glossary"]);
export type DedupeMatchReason = z.infer<typeof DedupeMatchReasonSchema>;

export const DedupeAmbiguityReasonSchema = z.enum(["short_english_term", "cross_domain"]);
export type DedupeAmbiguityReason = z.infer<typeof DedupeAmbiguityReasonSchema>;

export const DedupeActionKindSchema = z.enum([
  "attach_pending_to_concept",
  "merge_certified_alias",
  "merge_pending_pair",
]);
export type DedupeActionKind = z.infer<typeof DedupeActionKindSchema>;

export const DedupeCandidateSchema = z.strictObject({
  fingerprint: z.string().min(1),
  left_ref: DedupeRefSchema,
  right_ref: DedupeRefSchema,
  match_reason: DedupeMatchReasonSchema,
  score: z.number().min(0).max(1),
  ambiguous: z.boolean(),
  ambiguity_reasons: z.array(DedupeAmbiguityReasonSchema).default([]),
  cross_author: z.boolean(),
  cross_domain: z.boolean(),
  recommended_action: DedupeActionKindSchema,
  requires_steward_approval: z.boolean(),
});
export type DedupeCandidate = z.infer<typeof DedupeCandidateSchema>;

export const DedupeScanQuerySchema = z.strictObject({
  domain_id: z.string().min(1).optional(),
});
export type DedupeScanQuery = z.infer<typeof DedupeScanQuerySchema>;

export const DedupeScanResponseSchema = z.strictObject({
  items: z.array(DedupeCandidateSchema),
  total: z.number().int().min(0),
  ambiguous_count: z.number().int().min(0),
  scanned_at: z.string().min(1),
});
export type DedupeScanResponse = z.infer<typeof DedupeScanResponseSchema>;

export const DedupeAcceptRequestSchema = z.strictObject({
  fingerprint: z.string().min(1).optional(),
  left_ref_kind: DedupeRefKindSchema,
  left_ref_id: z.string().min(1),
  right_ref_kind: DedupeRefKindSchema,
  right_ref_id: z.string().min(1),
  primary_side: z.enum(["left", "right"]).optional(),
  expected_file_sha256: z.string().min(1).optional(),
});
export type DedupeAcceptRequest = z.infer<typeof DedupeAcceptRequestSchema>;

export const DedupeAcceptResponseSchema = z.strictObject({
  queued: z.boolean(),
  fingerprint: z.string().min(1),
  applied_action: DedupeActionKindSchema.optional(),
  primary_concept: ConceptSchema.optional(),
  primary_pending: PendingConceptSchema.optional(),
  file_sha256: z.string().min(1).optional(),
  ontology_version: z.number().int().min(1).optional(),
  proposal: ChangeProposalSchema.optional(),
});
export type DedupeAcceptResponse = z.infer<typeof DedupeAcceptResponseSchema>;

export const DedupeBatchAcceptRequestSchema = z.strictObject({
  items: z.array(DedupeAcceptRequestSchema).min(1).max(50),
});
export type DedupeBatchAcceptRequest = z.infer<typeof DedupeBatchAcceptRequestSchema>;

export const DedupeBatchAcceptResponseSchema = z.strictObject({
  results: z.array(DedupeAcceptResponseSchema),
  applied_count: z.number().int().min(0),
  queued_count: z.number().int().min(0),
});
export type DedupeBatchAcceptResponse = z.infer<typeof DedupeBatchAcceptResponseSchema>;

export const DedupeRejectRequestSchema = z.strictObject({
  fingerprint: z.string().min(1).optional(),
  left_ref_kind: DedupeRefKindSchema,
  left_ref_id: z.string().min(1),
  right_ref_kind: DedupeRefKindSchema,
  right_ref_id: z.string().min(1),
});
export type DedupeRejectRequest = z.infer<typeof DedupeRejectRequestSchema>;

export const DedupeRejectResponseSchema = z.strictObject({
  rejected: z.literal(true),
  fingerprint: z.string().min(1),
  entry: DecisionEntrySchema,
});
export type DedupeRejectResponse = z.infer<typeof DedupeRejectResponseSchema>;

// --- 建图建议（双路隔离：文档共现分 ‖ 已确认边图拓扑分）与写入前 1 跳预览 ---

export const RelationSuggestionEndpointSchema = z.strictObject({
  concept_id: z.string().min(1),
  name: z.string().min(1),
  domain_ids: z.array(z.string().min(1)).default([]),
  domain_names: z.array(z.string().min(1)).default([]),
  owner_user_id: z.string().min(1).nullable().optional(),
  author_label: z.string().min(1).nullable().optional(),
});
export type RelationSuggestionEndpoint = z.infer<typeof RelationSuggestionEndpointSchema>;

export const CooccurrenceScoreSchema = z.strictObject({
  score: z.number().min(0).max(1),
  shared_doc_count: z.number().int().min(0),
  shared_docs: z
    .array(
      z.strictObject({
        document_id: z.string().min(1),
        /** ADR-094：他人私有文档脱敏为空字符串，保留文档标题。 */
        relative_path: z.string(),
        title: z.string(),
      }),
    )
    .default([]),
});
export type CooccurrenceScore = z.infer<typeof CooccurrenceScoreSchema>;

/**
 * v3.1 M25（ADR-104 / VAL-15）段落/行窗口级共现：与既有文档级共现（`CooccurrenceScoreSchema`）
 * 正交——窗口级仅作细粒度依据与 `L{n}` 行号下钻展示，严禁把同文档计数重复加权进
 * `combined_score`（公式不变）。行号解析正则 `/^L?(\d+)$/i`；无行号 locator 安全降级：
 * 不参与行窗口计分，仅保留文档级共现。
 */
export const WindowCooccurrenceHitSchema = z.strictObject({
  document_id: z.string().min(1),
  /** ADR-094：他人私有文档脱敏为空字符串，保留文档标题与命中行摘录。 */
  relative_path: z.string(),
  title: z.string(),
  line: z.number().int().min(1),
  /** 原始 `L<n>` 行定位串（下钻展示用）。 */
  locator: z.string().min(1),
  excerpt: z.string(),
});
export type WindowCooccurrenceHit = z.infer<typeof WindowCooccurrenceHitSchema>;

export const WindowCooccurrenceScoreSchema = z.strictObject({
  score: z.number().min(0).max(1),
  shared_window_count: z.number().int().min(0),
  hits: z.array(WindowCooccurrenceHitSchema).default([]),
});
export type WindowCooccurrenceScore = z.infer<typeof WindowCooccurrenceScoreSchema>;

export const TopologyScoreSchema = z.strictObject({
  score: z.number().min(0).max(1),
  common_neighbor_count: z.number().int().min(0),
  common_neighbor_names: z.array(z.string().min(1)).default([]),
  adamic_adar: z.number().min(0),
});
export type TopologyScore = z.infer<typeof TopologyScoreSchema>;

export const AllowedSuggestionRelationTypeSchema = z.strictObject({
  key: RelationTypeIdentifierSchema,
  display_name: z.string().min(1),
  acyclic: z.boolean(),
});
export type AllowedSuggestionRelationType = z.infer<typeof AllowedSuggestionRelationTypeSchema>;

export const RelationSuggestionSchema = z.strictObject({
  fingerprint: z.string().min(1),
  source: RelationSuggestionEndpointSchema,
  target: RelationSuggestionEndpointSchema,
  recommended_relation_type: RelationTypeIdentifierSchema,
  allowed_relation_types: z.array(RelationTypeIdentifierSchema).min(1),
  cooccurrence: CooccurrenceScoreSchema,
  // v3.1 M25（ADR-104 / VAL-15）：可选窗口级共现细粒度依据（正交计分，不进 combined_score；
  // 无行号 locator 安全降级为缺省——仅保留文档级共现）。
  window_cooccurrence: WindowCooccurrenceScoreSchema.optional(),
  topology: TopologyScoreSchema,
  combined_score: z.number().min(0).max(1),
  rationale_draft: z.string().min(1),
  cross_author: z.boolean(),
  cross_domain: z.boolean(),
  requires_steward_approval: z.boolean(),
});
export type RelationSuggestion = z.infer<typeof RelationSuggestionSchema>;

export const RelationSuggestionsQuerySchema = z.strictObject({
  domain_id: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});
export type RelationSuggestionsQuery = z.infer<typeof RelationSuggestionsQuerySchema>;

export const RelationSuggestionsResponseSchema = z.strictObject({
  items: z.array(RelationSuggestionSchema),
  total: z.number().int().min(0),
  allowed_relation_types: z.array(AllowedSuggestionRelationTypeSchema),
  scanned_at: z.string().min(1),
});
export type RelationSuggestionsResponse = z.infer<typeof RelationSuggestionsResponseSchema>;

export const RelationPreviewQuerySchema = z.strictObject({
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
});
export type RelationPreviewQuery = z.infer<typeof RelationPreviewQuerySchema>;

export const RelationPreviewNeighborSchema = z.strictObject({
  concept_id: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["source", "target", "source_neighbor", "target_neighbor", "common_neighbor"]),
  existing_degree: z.number().int().min(0),
  delta_degree: z.number().int().min(0).max(1),
});
export type RelationPreviewNeighbor = z.infer<typeof RelationPreviewNeighborSchema>;

export const RelationPreviewEdgeSchema = z.strictObject({
  source_id: z.string().min(1),
  source_name: z.string().min(1),
  target_id: z.string().min(1),
  target_name: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
  is_new: z.boolean(),
});
export type RelationPreviewEdge = z.infer<typeof RelationPreviewEdgeSchema>;

export const RelationPreviewResponseSchema = z.strictObject({
  proposed_edge: RelationPreviewEdgeSchema,
  would_create_cycle: z.boolean(),
  already_exists: z.boolean(),
  relation_type_allowed: z.boolean(),
  affected_nodes: z.array(RelationPreviewNeighborSchema),
  one_hop_edges: z.array(RelationPreviewEdgeSchema),
  cross_author: z.boolean(),
  cross_domain: z.boolean(),
  requires_steward_approval: z.boolean(),
});
export type RelationPreviewResponse = z.infer<typeof RelationPreviewResponseSchema>;

export const RelationSuggestionAcceptRequestSchema = z.strictObject({
  fingerprint: z.string().min(1).optional(),
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
  rationale: z.string().trim().min(1),
});
export type RelationSuggestionAcceptRequest = z.infer<typeof RelationSuggestionAcceptRequestSchema>;

export const RelationSuggestionAcceptResponseSchema = z.strictObject({
  queued: z.boolean(),
  relation: RelationSchema.optional(),
  ontology_version: z.number().int().min(1).optional(),
  proposal: ChangeProposalSchema.optional(),
});
export type RelationSuggestionAcceptResponse = z.infer<
  typeof RelationSuggestionAcceptResponseSchema
>;

export const RelationSuggestionRejectRequestSchema = z.strictObject({
  fingerprint: z.string().min(1).optional(),
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
});
export type RelationSuggestionRejectRequest = z.infer<typeof RelationSuggestionRejectRequestSchema>;

export const RelationSuggestionRejectResponseSchema = z.strictObject({
  rejected: z.literal(true),
  fingerprint: z.string().min(1),
  entry: DecisionEntrySchema,
});
export type RelationSuggestionRejectResponse = z.infer<
  typeof RelationSuggestionRejectResponseSchema
>;

// --- v3.0 M24 治理清理清单（AC-R2-12，纯规则实时只读派生，不建 SQLite 持久表） ---

/**
 * 5 类清理项（契约 07）：`isolated_node`（size=1 孤立点）与 `isolated_subgraph`
 * （size≥2 碎片子图）严格互斥；`stale_updated` 默认阈值 90 天。
 */
export const GovernanceCleanupKindSchema = z.enum([
  "missing_summary",
  "missing_evidence",
  "isolated_node",
  "stale_updated",
  "isolated_subgraph",
]);
export type GovernanceCleanupKind = z.infer<typeof GovernanceCleanupKindSchema>;

export const GovernanceCleanupItemSchema = z.strictObject({
  kind: GovernanceCleanupKindSchema,
  concept_id: z.string().min(1),
  name: z.string().min(1),
  note_path: z.string(),
  /** 确定性中文明细（零解释性废话，直接给判定依据）。 */
  detail: z.string().min(1),
});
export type GovernanceCleanupItem = z.infer<typeof GovernanceCleanupItemSchema>;

// GET /api/assist/cleanup
export const CleanupListResponseSchema = z.strictObject({
  items: z.array(GovernanceCleanupItemSchema),
  total: z.number().int().min(0),
  scanned_at: z.string().min(1),
});
export type CleanupListResponse = z.infer<typeof CleanupListResponseSchema>;
