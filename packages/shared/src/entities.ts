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

/**
 * ADR-039 三维正交文档状态：`excluded_by_blacklist`（黑名单位）× `mount_status`（挂载位）
 * × `status`（同步态 synced|drifted）。移出黑名单或重新挂载绝不丢漂移。
 */
export const DocumentMountStatusSchema = z.enum(["mounted", "unmounted"]);
export type DocumentMountStatus = z.infer<typeof DocumentMountStatusSchema>;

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
    // ADR-039：sources.yaml 真身可选逻辑文档源（缺省按 "default" 解析，
    // 不注入默认值序列化，保持 0.1 真身字节兼容）。
    source_root: z.string().min(1).optional(),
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
    // ADR-039 三维正交投影字段：黑名单位 × 挂载位 × 同步态（status 保持不变）。
    // 带默认值：读取 0.1 投影数据时自动补齐，绝不丢漂移。
    source_root: z.string().min(1).default("default"),
    mount_status: DocumentMountStatusSchema.default("mounted"),
    excluded_by_blacklist: z.boolean().default(false),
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

// --- ontology.yaml governance config entries (ADR-039 / contract 06 §2.1) ---

/** 标签色板条目（`ontology.yaml#tags`）。`0.2` 仅解析兼容，行为落地归 `M6`。 */
export const TagDefSchema = z
  .object({
    name: z.string().min(1),
    color: z.string().optional(),
    description: z.string().optional(),
  })
  .strict();
export type TagDef = z.infer<typeof TagDefSchema>;

/**
 * 外部只读文档源定义（`ontology.yaml#source_roots`）。真身与 Git 仅存逻辑别名，
 * 本机绝对路径独存 `.gitignore` 的 `.cheeses/local-mounts.yaml`（ADR-039）。
 * `0.2` 仅解析兼容，外部挂载行为归 `1.1+`；`read_only` 恒为 `true`。
 */
export const SourceRootDefSchema = z
  .object({
    id: z.string().min(1),
    display_name: z.string().min(1),
    read_only: z.literal(true).optional().default(true),
  })
  .strict();
export type SourceRootDef = z.infer<typeof SourceRootDefSchema>;

/**
 * 目录黑名单条目（`ontology.yaml#ignore_paths`）。`0.2` 唯一落地行为的治理配置：
 * 系统硬排除叠加用户配置（EC-05），`VAL-06` 禁 `..` 穿越与覆盖系统硬排除目录。
 */
export const IgnorePathEntrySchema = z
  .object({
    source_root: z.string().min(1).default("default"),
    path_prefix: z.string().min(1),
    added_at: z.string().optional(),
  })
  .strict();
export type IgnorePathEntry = z.infer<typeof IgnorePathEntrySchema>;

// --- Four Truth YAML File Schemas ---

export const OntologyFileSchema = z
  .object({
    spec_version: SpecVersionSchema,
    ontology_version: z.number().int().min(1),
    domains: z.array(DomainSchema).min(1),
    rules: z.array(RuleSchema).default([]),
    // ADR-039 治理配置（兼容解析，缺省 []）：0.2 仅实现 ignore_paths 行为；
    // tags 行为归 M6，source_roots（外部只读源挂载）归 1.1+。
    tags: z.array(TagDefSchema).default([]),
    source_roots: z.array(SourceRootDefSchema).default([]),
    ignore_paths: z.array(IgnorePathEntrySchema).default([]),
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
