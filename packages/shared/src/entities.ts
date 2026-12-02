import { z } from "zod";
import { MAX_SUMMARY_LENGTH, RELATION_TYPES, SPEC_VERSION } from "./constants.js";

// --- Common scalar & enum schemas ---

export const SpecVersionSchema = z.literal(SPEC_VERSION);

export const RelationTypeSchema = z.enum(RELATION_TYPES);

export const AssertionOriginSchema = z.enum([
  "explicit_human",
  "explicit_wikilink",
  "machine_inferred",
]);
export type AssertionOrigin = z.infer<typeof AssertionOriginSchema>;

export const CertificationSchema = z.enum(["pending", "certified"]);
export type Certification = z.infer<typeof CertificationSchema>;

export const FormatStatusSchema = z.enum(["valid", "invalid"]);
export type FormatStatus = z.infer<typeof FormatStatusSchema>;

export const LifecycleSchema = z.enum(["active", "retired"]);
export type Lifecycle = z.infer<typeof LifecycleSchema>;

export const DocumentSyncStatusSchema = z.enum(["synced", "drifted"]);
export type DocumentSyncStatus = z.infer<typeof DocumentSyncStatusSchema>;

export const PropertyScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
export type PropertyScalar = z.infer<typeof PropertyScalarSchema>;

export const PropertiesSchema = z.record(z.string().min(1), PropertyScalarSchema);
export type ConceptProperties = z.infer<typeof PropertiesSchema>;

// --- Embedded Evidence (SSOT: replaces independent Provenance entity) ---

export const EvidenceSchema = z
  .object({
    document_id: z.string().min(1),
    relative_path: z.string().min(1),
    content_hash: z.string().min(1),
    locator: z.string().min(1),
    excerpt: z.string(),
  })
  .strict();

export type Evidence = z.infer<typeof EvidenceSchema>;

// --- Format Error (EC-04) ---

export const FormatErrorSchema = z
  .object({
    file: z.string().min(1),
    line: z.number().int().min(1).optional(),
    column: z.number().int().min(1).optional(),
    field: z.string().optional(),
    message: z.string().min(1),
  })
  .strict();

export type FormatError = z.infer<typeof FormatErrorSchema>;

// --- Wikilink Occurrence (for Document detail view & AST discovery) ---

export const WikilinkOccurrenceSchema = z
  .object({
    raw: z.string().min(1),
    target: z.string().min(1),
    alias: z.string().optional(),
    line: z.number().int().min(1),
    column: z.number().int().min(1).optional(),
    start_offset: z.number().int().min(0).optional(),
    end_offset: z.number().int().min(0).optional(),
    excerpt: z.string(),
  })
  .strict();

export type WikilinkOccurrence = z.infer<typeof WikilinkOccurrenceSchema>;

// --- Core Object 1: SourceDocument ---

export const SourceDocumentEntrySchema = z
  .object({
    id: z.string().min(1),
    relative_path: z.string().min(1),
    title: z.string(),
    acknowledged_hash: z.string().min(1),
    ingested_at: z.string().min(1),
    acknowledged_at: z.string().min(1),
    last_scanned_at: z.string().min(1).optional(),
  })
  .strict();

export type SourceDocumentEntry = z.infer<typeof SourceDocumentEntrySchema>;

export const SourceDocumentSchema = z
  .object({
    id: z.string().min(1),
    relative_path: z.string().min(1),
    title: z.string(),
    content_hash: z.string().min(1),
    acknowledged_hash: z.string().min(1),
    status: DocumentSyncStatusSchema,
    ingested_at: z.string().min(1),
    acknowledged_at: z.string().min(1),
    last_scanned_at: z.string().min(1).optional(),
  })
  .strict();

export type SourceDocument = z.infer<typeof SourceDocumentSchema>;

// --- Core Object 2: Concept ---
// NOTE: Strictly NO parent_concept_id and NO provenance_ids (SSOT rules).

export const ConceptFrontmatterSchema = z
  .object({
    spec_version: SpecVersionSchema,
    id: z.string().min(1),
    domain_ids: z.array(z.string().min(1)).min(1),
    name: z.string().trim().min(1),
    aliases: z.array(z.string()).default([]),
    summary: z.string().refine((val) => Array.from(val.trim()).length <= MAX_SUMMARY_LENGTH, {
      message: `简介不能超过 ${MAX_SUMMARY_LENGTH} 字`,
    }),
    tags: z.array(z.string()).default([]),
    certification: CertificationSchema,
    ontology_version: z.number().int().min(1),
    properties: PropertiesSchema.default({}),
    evidence: z.array(EvidenceSchema).default([]),
    lifecycle: LifecycleSchema.optional().default("active"),
  })
  .strict();

export type ConceptFrontmatter = z.infer<typeof ConceptFrontmatterSchema>;

export const ConceptSchema = z
  .object({
    id: z.string().min(1),
    domain_ids: z.array(z.string().min(1)).min(1),
    name: z.string().min(1),
    aliases: z.array(z.string()),
    summary: z.string(),
    key_points: z.array(z.string()),
    properties: PropertiesSchema,
    tags: z.array(z.string()),
    evidence: z.array(EvidenceSchema),
    certification: CertificationSchema,
    format_status: FormatStatusSchema,
    note_path: z.string(),
    lifecycle: LifecycleSchema,
    ontology_version: z.number().int().min(0),
  })
  .strict();

export type Concept = z.infer<typeof ConceptSchema>;

export const PendingConceptSchema = z
  .object({
    pending_key: z.string().min(1),
    name: z.string().min(1),
    certification: z.literal("pending"),
    evidence: z.array(EvidenceSchema).min(1),
  })
  .strict();

export type PendingConcept = z.infer<typeof PendingConceptSchema>;

// --- Core Object 3: Relation ---

export const RelationSchema = z
  .object({
    id: z.string().min(1),
    source_id: z.string().min(1),
    target_id: z.string().min(1),
    relation_type: RelationTypeSchema,
    rationale: z.string().trim().min(1),
    evidence: z.array(EvidenceSchema).default([]),
    assertion_origin: AssertionOriginSchema.default("explicit_human"),
    certification: z.literal("certified").default("certified"),
    lifecycle: LifecycleSchema.optional().default("active"),
    ontology_version: z.number().int().min(1).optional(),
    created_at: z.string().min(1).optional(),
  })
  .strict();

export type Relation = z.infer<typeof RelationSchema>;

// --- Auxiliary & Extension Slots (0.2 / 1.0 seams) ---

export const DomainSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    ai_accessible: z.boolean().default(false),
  })
  .strict();

export type Domain = z.infer<typeof DomainSchema>;

export const RuleSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    search_term: z.string().min(1),
  })
  .strict();

export type Rule = z.infer<typeof RuleSchema>;

export const RelationTypeDefSchema = z
  .object({
    key: RelationTypeSchema,
    display_name: z.string().min(1),
  })
  .strict();

export type RelationTypeDef = z.infer<typeof RelationTypeDefSchema>;

// --- Four Truth YAML File Schemas ---

export const OntologyFileSchema = z
  .object({
    spec_version: SpecVersionSchema,
    ontology_version: z.number().int().min(1),
    domains: z.array(DomainSchema).min(1),
    rules: z.array(RuleSchema).default([]),
    relation_types: z.array(RelationTypeDefSchema).min(1),
  })
  .strict();

export type OntologyFile = z.infer<typeof OntologyFileSchema>;

export const RelationsFileSchema = z
  .object({
    spec_version: SpecVersionSchema,
    ontology_version: z.number().int().min(1),
    relations: z.array(RelationSchema).default([]),
  })
  .strict();

export type RelationsFile = z.infer<typeof RelationsFileSchema>;

export const SourcesFileSchema = z
  .object({
    spec_version: SpecVersionSchema,
    documents: z.array(SourceDocumentEntrySchema).default([]),
  })
  .strict();

export type SourcesFile = z.infer<typeof SourcesFileSchema>;

export const DecisionEntrySchema = z
  .object({
    kind: z.literal("concept"),
    fingerprint: z.string().min(1),
    document_id: z.string().min(1),
    document_hash: z.string().min(1),
    rejected_at: z.string().min(1),
  })
  .strict();

export type DecisionEntry = z.infer<typeof DecisionEntrySchema>;

export const DecisionsFileSchema = z
  .object({
    spec_version: SpecVersionSchema,
    decisions: z.array(DecisionEntrySchema).default([]),
  })
  .strict();

export type DecisionsFile = z.infer<typeof DecisionsFileSchema>;

// --- 1.0 Auth Context Seam (injected as LocalOwner in 0.1) ---

export interface AuthContext {
  readonly role: "local_owner" | "contributor" | "ai_consumer";
  readonly actorId: string;
}

export const LOCAL_OWNER_AUTH_CONTEXT: AuthContext = {
  role: "local_owner",
  actorId: "local-owner",
};
