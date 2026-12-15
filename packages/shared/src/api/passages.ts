import { z } from "zod";

/**
 * v3.6 原段取材与关联契约（`M35` / `M36` / `M37` 共享真身）。
 * 精确字段与入出参以此文件为准；不包含任何带 I/O 的实现。
 */

export const PassageKindSchema = z.enum(["prose", "list", "code", "blockquote", "callout"]);
export type PassageKind = z.infer<typeof PassageKindSchema>;

export const PassageMatchModeSchema = z.enum(["same_passage", "scattered"]);
export type PassageMatchMode = z.infer<typeof PassageMatchModeSchema>;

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
  /** 仅经别名词典（`alias_glossary[]`）扩展命中时填写命中所用写法；原词直接命中时省略（ADR-113） */
  matched_alias: z.string().min(1).optional(),
  pii_tagged: z.boolean().optional(),
  links: z.lazy(() => z.array(MountedPassageLinkSchema)).optional(),
  hidden_link_count: z.number().int().min(0).optional(),
  followup_count: z.number().int().min(0).optional(),
});
export type PassageRecord = z.infer<typeof PassageRecordSchema>;

export const PassageCursorPayloadSchema = z.strictObject({
  library_id: z.string().min(1),
  index_epoch: z.string(),
  offset: z.number().int().min(0),
});
export type PassageCursorPayload = z.infer<typeof PassageCursorPayloadSchema>;

export const PassageSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1, "搜索关键词不能为空"),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  cursor: z.string().min(1).optional(),
  tutorial_mode: z.coerce.boolean().optional().default(false),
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

export const PassageLinkRelationTypeSchema = z.enum(["corrects", "followup", "same_event"]);
export type PassageLinkRelationType = z.infer<typeof PassageLinkRelationTypeSchema>;

export const PassageLinkOriginSchema = z.enum(["manual", "llm_confirmed"]);
export type PassageLinkOrigin = z.infer<typeof PassageLinkOriginSchema>;

export const PassageLinkStatusSchema = z.enum(["active", "needs_review"]);
export type PassageLinkStatus = z.infer<typeof PassageLinkStatusSchema>;

export const TextQuoteSelectorSchema = z.strictObject({
  exact: z.string().min(1).max(200),
  prefix: z.string().max(32),
  suffix: z.string().max(32),
});
export type TextQuoteSelector = z.infer<typeof TextQuoteSelectorSchema>;

export const PassageAnchorSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  block_id: z.string().min(1).nullable().optional(),
  selector: TextQuoteSelectorSchema,
  last_start_line: z.number().int().min(1),
  last_end_line: z.number().int().min(1),
});
export type PassageAnchor = z.infer<typeof PassageAnchorSchema>;

export const PassageLinkSchema = z.strictObject({
  id: z.string().min(1),
  relation_type: PassageLinkRelationTypeSchema,
  origin: PassageLinkOriginSchema,
  status: PassageLinkStatusSchema,
  source: PassageAnchorSchema,
  target: PassageAnchorSchema,
  created_by: z.string().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type PassageLink = z.infer<typeof PassageLinkSchema>;

export const MountedPassageLinkSchema = z.strictObject({
  link_id: z.string().min(1),
  relation_type: PassageLinkRelationTypeSchema,
  origin: PassageLinkOriginSchema,
  status: PassageLinkStatusSchema,
  direction: z.enum(["outgoing", "incoming"]),
  peer_document_id: z.string().min(1),
  peer_relative_path: z.string().min(1),
  peer_title: z.string(),
  peer_block_id: z.string().nullable(),
  peer_start_line: z.number().int().min(1),
  peer_end_line: z.number().int().min(1),
  peer_exact: z.string(),
  peer_event_date: z.string().nullable().optional(),
  created_by: z.string().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type MountedPassageLink = z.infer<typeof MountedPassageLinkSchema>;

export const CreatePassageLinkRequestSchema = z.strictObject({
  relation_type: PassageLinkRelationTypeSchema,
  source: PassageAnchorSchema,
  target: PassageAnchorSchema,
});
export type CreatePassageLinkRequest = z.infer<typeof CreatePassageLinkRequestSchema>;

export const CreatePassageLinkResponseSchema = z.strictObject({
  link: PassageLinkSchema,
});
export type CreatePassageLinkResponse = z.infer<typeof CreatePassageLinkResponseSchema>;

export const RebindPassageLinkRequestSchema = z.strictObject({
  side: z.enum(["source", "target"]),
  anchor: PassageAnchorSchema,
});
export type RebindPassageLinkRequest = z.infer<typeof RebindPassageLinkRequestSchema>;

export const RebindPassageLinkResponseSchema = z.strictObject({
  link: PassageLinkSchema,
});
export type RebindPassageLinkResponse = z.infer<typeof RebindPassageLinkResponseSchema>;

export const DeletePassageLinkResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: z.string().min(1),
});
export type DeletePassageLinkResponse = z.infer<typeof DeletePassageLinkResponseSchema>;

export const PassageFollowupAnchorMatchSchema = z.strictObject({
  kind: z.enum(["tag", "code", "version", "wikilink"]),
  value: z.string().min(1),
});
export type PassageFollowupAnchorMatch = z.infer<typeof PassageFollowupAnchorMatchSchema>;

export const PassageFollowupCandidateSchema = z.strictObject({
  passage: PassageRecordSchema,
  matched_anchors: z.array(PassageFollowupAnchorMatchSchema).min(1),
  linked: MountedPassageLinkSchema.nullable(),
});
export type PassageFollowupCandidate = z.infer<typeof PassageFollowupCandidateSchema>;

export const PassageFollowupsResponseSchema = z.strictObject({
  passage_id: z.string().min(1),
  items: z.array(PassageFollowupCandidateSchema),
  total: z.number().int().min(0),
});
export type PassageFollowupsResponse = z.infer<typeof PassageFollowupsResponseSchema>;

export const ProblemFileIssueKindSchema = z.enum(["ingest_failure", "pii", "needs_review"]);
export type ProblemFileIssueKind = z.infer<typeof ProblemFileIssueKindSchema>;

export const ProblemFilePiiHitSchema = z.strictObject({
  line: z.number().int().min(1),
  preview: z.string(),
});
export type ProblemFilePiiHit = z.infer<typeof ProblemFilePiiHitSchema>;

export const ProblemFileNeedsReviewLinkSchema = z.strictObject({
  link_id: z.string().min(1),
  side: z.enum(["source", "target"]),
  relation_type: PassageLinkRelationTypeSchema,
  exact: z.string(),
  last_start_line: z.number().int().min(1),
  last_end_line: z.number().int().min(1),
  peer_document_id: z.string().min(1).nullable(),
  peer_relative_path: z.string().min(1).nullable(),
  peer_hidden: z.boolean(),
});
export type ProblemFileNeedsReviewLink = z.infer<typeof ProblemFileNeedsReviewLinkSchema>;

export const ProblemFileItemSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  title: z.string(),
  issues: z.array(ProblemFileIssueKindSchema),
  ingest_error: z.string().nullable(),
  pii_hits: z.array(ProblemFilePiiHitSchema),
  needs_review_links: z.array(ProblemFileNeedsReviewLinkSchema),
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
