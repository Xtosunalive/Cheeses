import { z } from "zod";
import { MAX_KEY_POINTS, MAX_SUMMARY_LENGTH, MIN_KEY_POINTS } from "./constants.js";
import {
  CertificationSchema,
  ConceptSchema,
  DocumentSyncStatusSchema,
  EvidenceSchema,
  FormatErrorSchema,
  FormatStatusSchema,
  PropertiesSchema,
  RelationSchema,
  RelationTypeSchema,
  SourceDocumentSchema,
  WikilinkOccurrenceSchema,
} from "./entities.js";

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

// --- Shared Sub-schemas for API Responses ---

export const AutoCleanedRelationSchema = z
  .object({
    id: z.string(),
    source_id: z.string(),
    target_id: z.string(),
    relation_type: RelationTypeSchema,
    reason: z.string(),
  })
  .strict();
export type AutoCleanedRelation = z.infer<typeof AutoCleanedRelationSchema>;

export const AutoMovedDocumentSchema = z
  .object({
    from_path: z.string(),
    to_path: z.string(),
  })
  .strict();
export type AutoMovedDocument = z.infer<typeof AutoMovedDocumentSchema>;

export const InvalidConceptSummarySchema = z
  .object({
    id: z.string().optional(),
    note_path: z.string(),
    name: z.string().optional(),
    error: FormatErrorSchema,
  })
  .strict();
export type InvalidConceptSummary = z.infer<typeof InvalidConceptSummarySchema>;

export const EvidenceWithStatusSchema = EvidenceSchema.extend({
  source_exists: z.boolean(),
  source_status: DocumentSyncStatusSchema.optional(),
}).strict();
export type EvidenceWithStatus = z.infer<typeof EvidenceWithStatusSchema>;

export const ConceptRelationViewSchema = RelationSchema.extend({
  direction: z.enum(["outgoing", "incoming"]),
  peer_id: z.string(),
  peer_name: z.string(),
  relation_display_name: z.string(),
}).strict();
export type ConceptRelationView = z.infer<typeof ConceptRelationViewSchema>;

// --- 1. Write & Scan Requests / Responses (docs/03 §7.1.1) ---

// POST /api/documents/register
export const RegisterDocumentRequestSchema = z
  .object({
    relative_path: z.string().trim().min(1, "相对路径不能为空"),
  })
  .strict();
export type RegisterDocumentRequest = z.infer<typeof RegisterDocumentRequestSchema>;

export const RegisterDocumentResponseSchema = z
  .object({
    document: SourceDocumentSchema,
    newly_discovered_pending_count: z.number().int().min(0),
  })
  .strict();
export type RegisterDocumentResponse = z.infer<typeof RegisterDocumentResponseSchema>;

// POST /api/library/scan
export const ScanLibraryResponseSchema = z
  .object({
    scanned_docs: z.number().int().min(0),
    drifted_count: z.number().int().min(0),
    auto_removed_docs: z.array(z.string()),
    auto_removed_concepts: z.array(z.string()),
    auto_moved_docs: z.array(AutoMovedDocumentSchema),
    auto_cleaned_relations: z.array(AutoCleanedRelationSchema),
    invalid_concepts: z.array(InvalidConceptSummarySchema),
    pending_count: z.number().int().min(0),
  })
  .strict();
export type ScanLibraryResponse = z.infer<typeof ScanLibraryResponseSchema>;

// POST /api/library/rebuild-index
export const RebuildIndexResponseSchema = z
  .object({
    concepts_count: z.number().int().min(0),
    relations_count: z.number().int().min(0),
    documents_count: z.number().int().min(0),
    auto_removed_concepts: z.array(z.string()),
    auto_cleaned_relations: z.array(AutoCleanedRelationSchema),
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type RebuildIndexResponse = z.infer<typeof RebuildIndexResponseSchema>;

// POST /api/documents/:id/acknowledge
export const AcknowledgeDocumentResponseSchema = z
  .object({
    document: SourceDocumentSchema,
  })
  .strict();
export type AcknowledgeDocumentResponse = z.infer<typeof AcknowledgeDocumentResponseSchema>;

// POST /api/concepts/confirm
export const ConfirmConceptRequestSchema = z
  .object({
    pending_key: z.string().trim().min(1),
    name: z.string().trim().min(1, "概念名不能为空"),
    aliases: z.array(z.string().trim().min(1)).optional().default([]),
    summary: SummaryInputSchema,
    key_points: KeyPointsInputSchema,
    tags: z.array(z.string().trim().min(1)).optional().default([]),
    properties: PropertiesSchema.optional().default({}),
    domain_ids: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();
export type ConfirmConceptRequest = z.infer<typeof ConfirmConceptRequestSchema>;

// POST /api/concepts/reject
export const RejectConceptRequestSchema = z
  .object({
    pending_key: z.string().trim().min(1),
  })
  .strict();
export type RejectConceptRequest = z.infer<typeof RejectConceptRequestSchema>;

export const RejectConceptResponseSchema = z
  .object({
    rejected: z.literal(true),
  })
  .strict();
export type RejectConceptResponse = z.infer<typeof RejectConceptResponseSchema>;

// POST /api/concepts
export const CreateConceptRequestSchema = z
  .object({
    name: z.string().trim().min(1, "概念名不能为空"),
    aliases: z.array(z.string().trim().min(1)).optional().default([]),
    summary: SummaryInputSchema,
    key_points: KeyPointsInputSchema,
    tags: z.array(z.string().trim().min(1)).optional().default([]),
    properties: PropertiesSchema.optional().default({}),
    evidence: z.array(EvidenceSchema).optional(),
    domain_ids: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();
export type CreateConceptRequest = z.infer<typeof CreateConceptRequestSchema>;

// PATCH /api/concepts/:id
// Strictly forbids free_body_markdown or any unrecognized fields via .strict()
export const UpdateConceptRequestSchema = z
  .object({
    name: z.string().trim().min(1, "概念名不能为空"),
    aliases: z.array(z.string().trim().min(1)).optional(),
    summary: SummaryInputSchema,
    key_points: KeyPointsInputSchema,
    tags: z.array(z.string().trim().min(1)).optional(),
    properties: PropertiesSchema.optional(),
    append_evidence: EvidenceSchema.optional(),
    expected_file_sha256: z.string().min(1),
  })
  .strict();
export type UpdateConceptRequest = z.infer<typeof UpdateConceptRequestSchema>;

export const ConceptWriteResponseSchema = z
  .object({
    concept: ConceptSchema,
    file_sha256: z.string().min(1),
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type ConceptWriteResponse = z.infer<typeof ConceptWriteResponseSchema>;

// POST /api/relations
export const CreateRelationRequestSchema = z
  .object({
    source_id: z.string().min(1),
    target_id: z.string().min(1),
    relation_type: RelationTypeSchema,
    rationale: z.string().trim().min(1, "成立依据不能为空"),
    evidence: z.array(EvidenceSchema).optional().default([]),
  })
  .strict();
export type CreateRelationRequest = z.infer<typeof CreateRelationRequestSchema>;

export const CreateRelationResponseSchema = z
  .object({
    relation: RelationSchema,
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type CreateRelationResponse = z.infer<typeof CreateRelationResponseSchema>;

// DELETE /api/relations/:id
export const DeleteRelationResponseSchema = z
  .object({
    deleted: z.literal(true),
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type DeleteRelationResponse = z.infer<typeof DeleteRelationResponseSchema>;

// --- 2. Read-Only Query Requests / Responses (docs/03 §7.1.2) ---

// GET /api/system/status
export const SystemStatusCountsSchema = z
  .object({
    docs: z.number().int().min(0),
    drifted_docs: z.number().int().min(0),
    concepts: z.number().int().min(0),
    pending_concepts: z.number().int().min(0),
    invalid_concepts: z.number().int().min(0),
    relations: z.number().int().min(0),
  })
  .strict();
export type SystemStatusCounts = z.infer<typeof SystemStatusCountsSchema>;

export const SystemStatusResponseSchema = z
  .object({
    library_name: z.string(),
    ontology_version: z.number().int().min(0),
    last_scanned_at: z.string().nullable(),
    counts: SystemStatusCountsSchema,
    load_error: z.string().nullable(),
  })
  .strict();
export type SystemStatusResponse = z.infer<typeof SystemStatusResponseSchema>;

// GET /api/concepts
export const ConceptStatusFilterSchema = z.enum(["all", "pending", "certified", "invalid"]);
export type ConceptStatusFilter = z.infer<typeof ConceptStatusFilterSchema>;

export const ListConceptsQuerySchema = z
  .object({
    status: ConceptStatusFilterSchema.optional().default("all"),
    tag: z.string().optional(),
    q: z.string().optional(),
  })
  .strict();
export type ListConceptsQuery = z.infer<typeof ListConceptsQuerySchema>;

export const ConceptCardSchema = z
  .object({
    id: z.string(),
    pending_key: z.string().optional(),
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
    first_evidence_excerpt: z.string().optional(),
    first_evidence_path: z.string().optional(),
    has_drifted_source: z.boolean().optional(),
  })
  .strict();
export type ConceptCard = z.infer<typeof ConceptCardSchema>;

export const ListConceptsResponseSchema = z
  .object({
    items: z.array(ConceptCardSchema),
    counts: z
      .object({
        all: z.number().int().min(0),
        pending: z.number().int().min(0),
        certified: z.number().int().min(0),
        invalid: z.number().int().min(0),
      })
      .strict(),
    tags: z.array(z.string()),
  })
  .strict();
export type ListConceptsResponse = z.infer<typeof ListConceptsResponseSchema>;

// GET /api/concepts/:id
export const ConceptDetailResponseSchema = z
  .object({
    concept: ConceptSchema,
    file_sha256: z.string(),
    free_body_markdown: z.string(),
    relations: z.array(ConceptRelationViewSchema),
    evidence: z.array(EvidenceWithStatusSchema),
    format_error: FormatErrorSchema.optional(),
    all_sources_removed: z.boolean(),
  })
  .strict();
export type ConceptDetailResponse = z.infer<typeof ConceptDetailResponseSchema>;

// GET /api/concepts/pending/:pending_key
export const PendingConceptDetailResponseSchema = z
  .object({
    pending_key: z.string(),
    name: z.string(),
    certification: z.literal("pending"),
    evidence: z.array(EvidenceWithStatusSchema),
  })
  .strict();
export type PendingConceptDetailResponse = z.infer<typeof PendingConceptDetailResponseSchema>;

// GET /api/documents & GET /api/documents/:id
export const ListDocumentsQuerySchema = z
  .object({
    drifted_only: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
    q: z.string().optional(),
  })
  .strict();
export type ListDocumentsQuery = z.infer<typeof ListDocumentsQuerySchema>;

export interface DocumentTreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  document_id?: string;
  status?: "synced" | "drifted";
  children?: DocumentTreeNode[];
}

export const DocumentTreeNodeSchema: z.ZodType<DocumentTreeNode> = z.lazy(() =>
  z
    .object({
      name: z.string(),
      path: z.string(),
      kind: z.enum(["dir", "file"]),
      document_id: z.string().optional(),
      status: DocumentSyncStatusSchema.optional(),
      children: z.array(DocumentTreeNodeSchema).optional(),
    })
    .strict(),
);

export const DocumentListItemSchema = SourceDocumentSchema.extend({
  concepts_count: z.number().int().min(0),
  pending_count: z.number().int().min(0),
}).strict();
export type DocumentListItem = z.infer<typeof DocumentListItemSchema>;

export const ListDocumentsResponseSchema = z
  .object({
    items: z.array(DocumentListItemSchema),
    tree: z.array(DocumentTreeNodeSchema),
    total: z.number().int().min(0),
    drifted_count: z.number().int().min(0),
  })
  .strict();
export type ListDocumentsResponse = z.infer<typeof ListDocumentsResponseSchema>;

export const DocumentMentionedConceptSchema = z
  .object({
    kind: z.enum(["certified", "pending"]),
    id: z.string().optional(),
    pending_key: z.string().optional(),
    name: z.string(),
    locator: z.string(),
    excerpt: z.string(),
    lines: z.array(z.number().int().positive()).optional(),
    matched_targets: z.array(z.string()).optional(),
    match_source: z.enum(["wikilink", "evidence"]).optional(),
    evidence_lines: z.array(z.number().int().positive()).optional(),
  })
  .strict();
export type DocumentMentionedConcept = z.infer<typeof DocumentMentionedConceptSchema>;

export const DocumentDetailResponseSchema = z
  .object({
    document: SourceDocumentSchema,
    content_markdown: z.string(),
    wikilinks: z.array(WikilinkOccurrenceSchema),
    mentioned_concepts: z.array(DocumentMentionedConceptSchema),
    source_tags: z.array(z.string()).optional(),
  })
  .strict();
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;

// GET /api/graph
export const GraphQuerySchema = z
  .object({
    center_id: z.string().optional(),
    relation_type: RelationTypeSchema.optional(),
  })
  .strict();
export type GraphQuery = z.infer<typeof GraphQuerySchema>;

export const GraphNodeEvidencePreviewSchema = z
  .object({
    document_id: z.string(),
    relative_path: z.string(),
    locator: z.string(),
    source_exists: z.boolean(),
  })
  .strict();
export type GraphNodeEvidencePreview = z.infer<typeof GraphNodeEvidencePreviewSchema>;

export const GraphNodeSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    aliases: z.array(z.string()),
    summary: z.string(),
    key_points: z.array(z.string()),
    properties: PropertiesSchema,
    tags: z.array(z.string()),
    note_path: z.string(),
    evidence_count: z.number().int().min(0),
    first_evidence: GraphNodeEvidencePreviewSchema.optional(),
    is_center: z.boolean().optional(),
  })
  .strict();
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z
  .object({
    id: z.string(),
    source_id: z.string(),
    target_id: z.string(),
    relation_type: RelationTypeSchema,
    relation_display_name: z.string(),
    rationale: z.string(),
  })
  .strict();
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphResponseSchema = z
  .object({
    center_id: z.string().nullable(),
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
  })
  .strict();
export type GraphResponse = z.infer<typeof GraphResponseSchema>;
