import { z } from "zod";

/**
 * v3.6 原段取材、共同线索相关记录与问题文件契约（`M35` / `M36` / `M37` 共享真身，D22 修订）。
 * 精确字段与入出参以此文件为准；手工原段关系、重指认与关联失配已按 ADR-115 退出。
 */

export const PassageKindSchema = z.enum(["prose", "list", "code", "blockquote", "callout"]);
export type PassageKind = z.infer<typeof PassageKindSchema>;

export const PassageMatchModeSchema = z.enum(["same_passage", "scattered"]);
export type PassageMatchMode = z.infer<typeof PassageMatchModeSchema>;

/** v3.8 W2（ADR-124 / ADR-127）：原段召回来源标识（界面仅作「精准匹配 / 语义补全」区分，不暴露裸分值）。 */
export const PassageRecallSourceSchema = z.enum(["fts", "semantic"]);
export type PassageRecallSource = z.infer<typeof PassageRecallSourceSchema>;

/** v3.8 W2（ADR-124）：原段检索路由标识。 */
export const PassageRecallRouteSchema = z.enum(["exact_fts", "hybrid_semantic", "fts_only"]);
export type PassageRecallRoute = z.infer<typeof PassageRecallRouteSchema>;

/** v3.8 W2（ADR-124）：向量召回降级原因码（端点故障/未配置/隐私阻断均显式告知，零静默失败）。 */
export const PassageSearchDegradedReasonSchema = z.enum([
  "embedding_not_configured",
  "embedding_not_enabled",
  "embedding_endpoint_unreachable",
  "embedding_endpoint_timeout",
  "embedding_endpoint_error",
  "embedding_pii_blocked",
]);
export type PassageSearchDegradedReason = z.infer<typeof PassageSearchDegradedReasonSchema>;

export const PassageAnchorsSchema = z.strictObject({
  tags: z.array(z.string()),
  codes: z.array(z.string()),
  versions: z.array(z.string()),
  wikilinks: z.array(z.string()),
  project_scope: z.string().nullable(),
});
export type PassageAnchors = z.infer<typeof PassageAnchorsSchema>;

export const PassageRecordSchema = z.strictObject({
  passage_id: z.string().min(1),
  document_id: z.string().min(1),
  source_root: z.string().min(1),
  relative_path: z.string().min(1),
  dir_path: z.string(),
  document_title: z.string(),
  heading_path: z.array(z.string()),
  passage_kind: PassageKindSchema,
  block_id: z.string().nullable(),
  start_line: z.number().int().min(1),
  end_line: z.number().int().min(1),
  char_count: z.number().int().min(0),
  passage_hash: z.string().min(1),
  anchors: PassageAnchorsSchema,
  event_date: z.string().nullable(),
  ordinal: z.number().int().min(0),
  content: z.string(),
  match_mode: PassageMatchModeSchema.optional(),
  recall_source: PassageRecallSourceSchema.optional(),
  /** 仅经别名词典（`alias_glossary[]`）扩展命中时填写命中所用写法；原词直接命中时省略（ADR-113） */
  matched_alias: z.string().min(1).optional(),
  pii_tagged: z.boolean().optional(),
  followup_count: z.number().int().min(0).optional(),
});
export type PassageRecord = z.infer<typeof PassageRecordSchema>;

export const PassageCursorPayloadSchema = z.strictObject({
  library_id: z.string().min(1),
  index_epoch: z.string(),
  offset: z.number().int().min(0),
});
export type PassageCursorPayload = z.infer<typeof PassageCursorPayloadSchema>;

const StrictQueryBooleanSchema = z.preprocess((value) => {
  if (value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (lowered === "true" || lowered === "1") return true;
    if (lowered === "false" || lowered === "0") return false;
  }
  return value;
}, z.boolean());

export const PassageSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1, "搜索关键词不能为空"),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  cursor: z.string().min(1).optional(),
  tutorial_mode: StrictQueryBooleanSchema.default(false),
  project_scope: z.string().trim().min(1).optional(),
  dir_prefix: z.string().trim().min(1).optional(),
  passage_kind: PassageKindSchema.optional(),
});
export type PassageSearchQuery = z.infer<typeof PassageSearchQuerySchema>;

export const PassageSearchResponseSchema = z.strictObject({
  items: z.array(PassageRecordSchema),
  next_cursor: z.string().nullable(),
  total: z.number().int().min(0),
  cursor_invalidated: z.boolean().optional(),
  recall_route: PassageRecallRouteSchema.optional(),
  degraded_reason: PassageSearchDegradedReasonSchema.optional(),
});
export type PassageSearchResponse = z.infer<typeof PassageSearchResponseSchema>;

export const PassageContextQuerySchema = z.strictObject({
  before: z.coerce.number().int().min(0).max(5).optional().default(1),
  after: z.coerce.number().int().min(0).max(5).optional().default(1),
});
export type PassageContextQuery = z.infer<typeof PassageContextQuerySchema>;

export const PassageContextResponseSchema = z.strictObject({
  target: PassageRecordSchema,
  before: z.array(PassageRecordSchema),
  after: z.array(PassageRecordSchema),
});
export type PassageContextResponse = z.infer<typeof PassageContextResponseSchema>;

export const PassageFollowupAnchorMatchSchema = z.strictObject({
  kind: z.enum(["tag", "code", "version", "wikilink"]),
  value: z.string().min(1),
});
export type PassageFollowupAnchorMatch = z.infer<typeof PassageFollowupAnchorMatchSchema>;

export const PassageFollowupCandidateSchema = z.strictObject({
  passage: PassageRecordSchema,
  matched_anchors: z.array(PassageFollowupAnchorMatchSchema).min(1),
});
export type PassageFollowupCandidate = z.infer<typeof PassageFollowupCandidateSchema>;

export const PassageFollowupsResponseSchema = z.strictObject({
  passage_id: z.string().min(1),
  items: z.array(PassageFollowupCandidateSchema),
  total: z.number().int().min(0),
});
export type PassageFollowupsResponse = z.infer<typeof PassageFollowupsResponseSchema>;

export const ProblemFileIssueKindSchema = z.enum(["ingest_failure", "pii"]);
export type ProblemFileIssueKind = z.infer<typeof ProblemFileIssueKindSchema>;

export const ProblemFilePiiHitSchema = z.strictObject({
  line: z.number().int().min(1),
  preview: z.string(),
});
export type ProblemFilePiiHit = z.infer<typeof ProblemFilePiiHitSchema>;

export const ProblemFileItemSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  title: z.string(),
  issues: z.array(ProblemFileIssueKindSchema),
  /** 是否具备可读正文：未挂载/收录失败为 false，前端不得提供虚假跳转。 */
  readable: z.boolean(),
  ingest_error: z.string().nullable(),
  pii_hits: z.array(ProblemFilePiiHitSchema),
  external_exposure_status: z.enum(["exposed_via_domain", "not_exposed", "restricted"]),
  exposed_domains: z.array(z.string()),
  target_action: z.enum(["document", "backup_restore"]).optional(),
});
export type ProblemFileItem = z.infer<typeof ProblemFileItemSchema>;

export const ProblemFilesResponseSchema = z.strictObject({
  items: z.array(ProblemFileItemSchema),
  total: z.number().int().min(0),
});
export type ProblemFilesResponse = z.infer<typeof ProblemFilesResponseSchema>;
