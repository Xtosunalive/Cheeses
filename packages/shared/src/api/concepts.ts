import { z } from "zod";
import { MAX_KEY_POINTS, MAX_SUMMARY_LENGTH, MIN_KEY_POINTS } from "../constants.js";
import {
  CertificationSchema,
  ConceptSchema,
  DocumentSyncStatusSchema,
  EvidenceSchema,
  FormatErrorSchema,
  FormatStatusSchema,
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
  .min(MIN_KEY_POINTS, `至少填写 ${MIN_KEY_POINTS} 条要点`)
  .max(MAX_KEY_POINTS, `最多填写 ${MAX_KEY_POINTS} 条要点`);

// --- Shared sub-schemas for concept read views ---

export const EvidenceWithStatusSchema = EvidenceSchema.extend({
  source_exists: z.boolean(),
  source_status: DocumentSyncStatusSchema.optional(),
});
export type EvidenceWithStatus = z.infer<typeof EvidenceWithStatusSchema>;

const EvidenceDocumentGroupSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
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

// POST /api/concepts/confirm
export const ConfirmConceptRequestSchema = z.strictObject({
  pending_key: z.string().trim().min(1),
  name: z.string().trim().min(1, "概念名不能为空"),
  aliases: z.array(z.string().trim().min(1)).optional().default([]),
  summary: SummaryInputSchema,
  key_points: KeyPointsInputSchema,
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  properties: PropertiesSchema.optional().default({}),
  domain_ids: z.array(z.string().min(1)).min(1).optional(),
  allow_duplicate_name: z.boolean().optional(),
});
export type ConfirmConceptRequest = z.infer<typeof ConfirmConceptRequestSchema>;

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
  properties: PropertiesSchema.optional(),
  append_evidence: EvidenceSchema.optional(),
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

const ConceptGroupBySchema = z.enum(["flat", "domain", "dir", "file"]);
export type ConceptGroupBy = z.infer<typeof ConceptGroupBySchema>;

export const ListConceptsQuerySchema = z.strictObject({
  status: ConceptStatusFilterSchema.optional().default("all"),
  tag: z.string().optional(),
  domain_id: z.string().optional(),
  group_by: ConceptGroupBySchema.optional().default("flat"),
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
  first_evidence_excerpt: z.string().optional(),
  first_evidence_path: z.string().optional(),
  has_drifted_source: z.boolean().optional(),
  pii_tagged: z.boolean().optional(),
});
export type ConceptCard = z.infer<typeof ConceptCardSchema>;

const ConceptGroupSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  count: z.number().int().min(0),
  items: z.array(ConceptCardSchema),
});
export type ConceptGroup = z.infer<typeof ConceptGroupSchema>;

export const ListConceptsResponseSchema = z.strictObject({
  items: z.array(ConceptCardSchema),
  groups: z.array(ConceptGroupSchema).optional(),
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

// GET /api/concepts/:id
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
});
export type PendingConceptDetailResponse = z.infer<typeof PendingConceptDetailResponseSchema>;
