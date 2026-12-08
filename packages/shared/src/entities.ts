import { z } from "zod";
import { AiPreferencesSchema } from "./ai-models.js";
import {
  MAX_SUMMARY_LENGTH,
  RELATION_TYPES,
  RELATION_TYPE_KEY_PATTERN,
  SPEC_VERSION,
} from "./constants.js";
import {
  AccessPolicySchema,
  DecisionEntrySchema,
  DomainSchema,
  IgnorePathEntrySchema,
  MemberSourceDirSchema,
  RuleSchema,
  SourceRootDefSchema,
  TagDefSchema,
} from "./entities-governance.js";

export {
  type AccessPolicy,
  AccessPolicySchema,
  type AiProcessingPolicy,
  AiProcessingPolicySchema,
  type DecisionEntry,
  DecisionEntrySchema,
  DomainColorSchema,
  type Domain,
  DomainSchema,
  type IgnorePathEntry,
  IgnorePathEntrySchema,
  type McpExposurePolicy,
  McpExposurePolicySchema,
  type MemberSourceDir,
  MemberSourceDirSchema,
  type Rule,
  RuleSchema,
  type SourceRootDef,
  SourceRootDefSchema,
  type TagDef,
  TagDefSchema,
} from "./entities-governance.js";

// --- Common scalar & enum schemas ---

export const SpecVersionSchema = z.literal(SPEC_VERSION);

/** 内置 5 种通用关系类型（自定义关系类型走 `RELATION_TYPE_KEY_PATTERN` 动态注册）。 */
export const RelationTypeSchema = z.enum(RELATION_TYPES);

/** 关系类型标识（含自定义注册类型）：大写字母开头、仅大写字母/数字/下划线、总长 2–32。 */
export const RelationTypeIdentifierSchema = z
  .string()
  .regex(
    RELATION_TYPE_KEY_PATTERN,
    "关系类型 key 必须为大写字母开头的大写字母/数字/下划线（2-32 位）",
  );
export type RelationTypeIdentifier = z.infer<typeof RelationTypeIdentifierSchema>;

/**
 * 关系断言来源（契约 06 §2.2）：`ai_confirmed` 为 `1.0` 新增——AI 候选关系经人工确认
 * 落盘时登记；省略默认 `explicit_human`（旧库零改动兼容）。
 */
export const AssertionOriginSchema = z.enum([
  "explicit_human",
  "explicit_wikilink",
  "machine_inferred",
  "ai_confirmed",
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

export const EvidenceSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  content_hash: z.string().min(1),
  locator: z.string().min(1),
  excerpt: z.string(),
});

export type Evidence = z.infer<typeof EvidenceSchema>;

// --- Format Error (EC-04) ---

export const FormatErrorSchema = z.strictObject({
  file: z.string().min(1),
  line: z.number().int().min(1).optional(),
  column: z.number().int().min(1).optional(),
  field: z.string().optional(),
  message: z.string().min(1),
});

export type FormatError = z.infer<typeof FormatErrorSchema>;

// --- Wikilink Occurrence (for Document detail view & AST discovery) ---

export const WikilinkOccurrenceSchema = z.strictObject({
  raw: z.string().min(1),
  target: z.string().min(1),
  alias: z.string().optional(),
  line: z.number().int().min(1),
  column: z.number().int().min(1).optional(),
  start_offset: z.number().int().min(0).optional(),
  end_offset: z.number().int().min(0).optional(),
  excerpt: z.string(),
});

export type WikilinkOccurrence = z.infer<typeof WikilinkOccurrenceSchema>;

// --- Core Object 1: SourceDocument ---

export const SourceDocumentEntrySchema = z.strictObject({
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
  /** v2.0（ADR-091）：文档归属作者用户 ID（可选，缺省兼容旧库）。 */
  author_user_id: z.string().min(1).nullable().optional(),
});

export type SourceDocumentEntry = z.infer<typeof SourceDocumentEntrySchema>;

export const SourceDocumentSchema = z.strictObject({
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
  author_user_id: z.string().min(1).nullable().optional(),
  author_locked: z.boolean().optional(),
});

export type SourceDocument = z.infer<typeof SourceDocumentSchema>;

// --- Core Object 2: Concept ---
// NOTE: Strictly NO parent_concept_id and NO provenance_ids (SSOT rules).

export const ConceptFrontmatterSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  id: z.string().min(1),
  domain_ids: z.array(z.string().min(1)).min(1),
  name: z.string().trim().min(1),
  aliases: z.array(z.string()).default([]),
  summary: z.string().refine((val) => Array.from(val.trim()).length <= MAX_SUMMARY_LENGTH, {
    message: `简介不能超过 ${MAX_SUMMARY_LENGTH} 字`,
  }),
  tags: z.array(z.string()).default([]),
  // v3.0 M24（VAL-13）：可选概念类型；省略/空白视为未分类（旧库零迁移零报错），
  // 非空必须匹配 `ontology.yaml#concept_types[]` 已注册 key（写侧 validateConceptTypeKey）。
  type: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().min(1).max(32).optional(),
  ),
  certification: CertificationSchema,
  ontology_version: z.number().int().min(1),
  properties: PropertiesSchema.default({}),
  evidence: z.array(EvidenceSchema).default([]),
  lifecycle: LifecycleSchema.optional().default("active"),
  created_by_user_id: z.string().min(1).optional(),
  updated_by_user_id: z.string().min(1).optional(),
});

export type ConceptFrontmatter = z.infer<typeof ConceptFrontmatterSchema>;

export const ConceptSchema = z.strictObject({
  id: z.string().min(1),
  domain_ids: z.array(z.string().min(1)).min(1),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  summary: z.string(),
  key_points: z.array(z.string()),
  properties: PropertiesSchema,
  tags: z.array(z.string()),
  /** v3.0 M24（VAL-13）：可选概念类型 key（省略 = 未分类；仅已注册 key 可落盘）。 */
  type: z.string().min(1).optional(),
  evidence: z.array(EvidenceSchema),
  certification: CertificationSchema,
  format_status: FormatStatusSchema,
  note_path: z.string(),
  lifecycle: LifecycleSchema,
  ontology_version: z.number().int().min(0),
  created_by_user_id: z.string().min(1).nullable().optional(),
  updated_by_user_id: z.string().min(1).nullable().optional(),
});

export type Concept = z.infer<typeof ConceptSchema>;

export const PendingConceptOriginSchema = z.enum(["wikilink", "llm_discovery", "manual_selection"]);
export type PendingConceptOrigin = z.infer<typeof PendingConceptOriginSchema>;

/**
 * 运行态 pending 候选（AST 双链 / LLM 发现统一承载，契约 06 §5.1）：
 * `origin` 缺省 `"wikilink"`（旧库与既有发现器零改动兼容）；`llm_discovery` 行由 M9
 * 管线显式标注并关联 `ai_runs.run_id`（M9 扩列：draft_summary / draft_properties）。类型取 z.input：
 * 构造侧 origin 与 M9 扩列字段均可省略。候选的建议知识域不落库（`ADR-095`：读取时由
 * 可见来源文档的 `resolved_domain_ids` 推导，见 `ConceptCardSchema.suggested_domain_ids`）。
 */
export const PendingConceptSchema = z.strictObject({
  pending_key: z.string().min(1),
  origin: PendingConceptOriginSchema.optional().default("wikilink"),
  /** LLM 发现时关联 `ai_runs.run_id`；wikilink 候选缺省空串。 */
  run_id: z.string().optional().default(""),
  name: z.string().min(1),
  certification: z.literal("pending"),
  /** LLM 候选的简介草稿（确认前仅供参考，不落真身）；wikilink 候选缺省空串。 */
  draft_summary: z.string().optional().default(""),
  /** v1.4（ADR-085）：LLM 阶段 1 产出的核心要点草稿（1–5 条，确认页与浮卡预填）。 */
  draft_key_points: z.array(z.string().min(1)).optional().default([]),
  /** 同义归并采纳时并入主词的次词名（暂存派生层，确认落盘时转为概念 aliases）。 */
  draft_aliases: z.array(z.string().min(1)).optional().default([]),
  /** LLM 候选的自由属性建议草稿。 */
  draft_properties: PropertiesSchema.optional().default({}),
  /** v2.0（ADR-091）：文档归属作者用户 ID（用于作者自理与 Steward 队列分片）。 */
  owner_user_id: z.string().min(1).nullable().optional(),
  evidence: z.array(EvidenceSchema).min(1),
});

export type PendingConcept = z.input<typeof PendingConceptSchema>;

// --- Core Object 3: Relation ---

export const RelationSchema = z.strictObject({
  id: z.string().min(1),
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  // 1.0 放开为动态注册类型标识（含自定义 key）；写侧「必须已注册」归 VAL-04 动态校验。
  relation_type: RelationTypeIdentifierSchema,
  rationale: z.string().trim().min(1),
  evidence: z.array(EvidenceSchema).default([]),
  assertion_origin: AssertionOriginSchema.default("explicit_human"),
  certification: z.literal("certified").default("certified"),
  lifecycle: LifecycleSchema.optional().default("active"),
  ontology_version: z.number().int().min(1).optional(),
  created_at: z.string().min(1).optional(),
  created_by_user_id: z.string().min(1).optional(),
});

export type Relation = z.infer<typeof RelationSchema>;

/**
 * 关系类型定义（契约 06 §2.1）：`key` 放开为 `[A-Z][A-Z0-9_]{1,31}` 以支持自定义注册；
 * `acyclic` 缺省 false（BROADER 强制 true，见 `isAcyclicRelationType`）；`ai_candidate`
 * 缺省 true（控制是否允许 AI 提候选）。
 */
export const RelationTypeDefSchema = z.strictObject({
  key: RelationTypeIdentifierSchema,
  display_name: z.string().min(1),
  acyclic: z.boolean().optional().default(false),
  ai_candidate: z.boolean().optional().default(true),
});

export type RelationTypeDef = z.infer<typeof RelationTypeDefSchema>;

/**
 * v3.0 M24 可选概念类型定义（VAL-13，契约 06 §一.2）：`ontology.yaml#concept_types[]`
 * 动态注册（C 档系统配置，仅 Owner 可写）。`key` 唯一合法（trim 后 1–32 位）；`label`
 * 为界面显示名；`suggested_property_keys` 为松散推荐属性键名——仅前端预填提示、留空不拦。
 */
export const ConceptTypeDefSchema = z.strictObject({
  key: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).optional(),
  suggested_property_keys: z.array(z.string().trim().min(1)).default([]),
});

export type ConceptTypeDef = z.infer<typeof ConceptTypeDefSchema>;

/**
 * v3.1 M25 全局别名/缩写/曾用名兜底词典条目（ADR-104 / VAL-17，契约 06 §一.2）：
 * `ontology.yaml#alias_glossary[]` 为 C 档系统配置（仅 Owner 经 `Command` 原子写）。
 * `canonical` 为规范词（trim 后全表唯一）；`aliases` 为该规范词的别名/缩写/曾用名
 * （条内去重、非空，且不得与任何规范词撞名——写前 `validateAliasGlossaryDefs` 硬拦）。
 */
export const AliasGlossaryEntrySchema = z.strictObject({
  canonical: z.string().trim().min(1).max(120),
  aliases: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  description: z.string().trim().max(200).optional(),
});

export type AliasGlossaryEntry = z.infer<typeof AliasGlossaryEntrySchema>;

// --- Four Truth YAML File Schemas ---

export const OntologyFileSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  ontology_version: z.number().int().min(1),
  domains: z.array(DomainSchema).min(1),
  rules: z.array(RuleSchema).default([]),
  // ADR-039 治理配置（兼容解析，缺省 []）：0.2 仅实现 ignore_paths 行为；
  // tags 行为归 M6，source_roots（外部只读源挂载）归 1.1+。
  tags: z.array(TagDefSchema).default([]),
  source_roots: z.array(SourceRootDefSchema).default([]),
  ignore_paths: z.array(IgnorePathEntrySchema).default([]),
  /** v2.0（ADR-094）：成员私有材料目录归属（按最长前缀派生 author_user_id）。 */
  member_source_dirs: z.array(MemberSourceDirSchema).optional(),
  relation_types: z.array(RelationTypeDefSchema).min(1),
  // v3.0 M24（VAL-13）新增可选块（契约 06 §一.2）：省缺省 []（旧库零迁移）。
  concept_types: z.array(ConceptTypeDefSchema).default([]),
  // v3.1 M25（ADR-104 / VAL-17）新增可选块：全局别名词典，缺省 []（旧库省略零迁移）。
  alias_glossary: z.array(AliasGlossaryEntrySchema).default([]),
  // 1.0 新增可选块（契约 06 §2.1）：省略时全部取默认值（prefault 经内层 schema 解析补齐）。
  ai_preferences: AiPreferencesSchema.optional().prefault({}),
  // v1.3 新增独立访问策略块（ADR-073，契约 06 §2.1）：保持 optional——缺省即旧库
  // 「待保守迁移」信号，服务端 Loader 仅内存派生兼容态，绝不静默补写磁盘真身。
  access_policy: AccessPolicySchema.optional(),
});

export type OntologyFile = z.infer<typeof OntologyFileSchema>;

export const RelationsFileSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  ontology_version: z.number().int().min(1),
  relations: z.array(RelationSchema).default([]),
});

export type RelationsFile = z.infer<typeof RelationsFileSchema>;

export const SourcesFileSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  documents: z.array(SourceDocumentEntrySchema).default([]),
});

export type SourcesFile = z.infer<typeof SourcesFileSchema>;

export const DecisionsFileSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  decisions: z.array(DecisionEntrySchema).default([]),
});

export type DecisionsFile = z.infer<typeof DecisionsFileSchema>;

/**
 * 单源概念有效态判别谓词（v2.3 M21 收敛前后端重复内联判断）：
 * 已认证（`certification === "certified"`）且格式有效（`format_status === "valid"`）。
 */
export function isCertifiedValidConcept(concept: {
  readonly certification: string;
  readonly format_status: string;
}): boolean {
  return concept.certification === "certified" && concept.format_status === "valid";
}

// --- 1.0 Auth Context（ADR-050）：真身定义于 ./auth-context.js，此处向后兼容再导出 ---

export {
  type AuthContext,
  AI_CONSUMER_AUTH_CONTEXT,
  LOCAL_OWNER_AUTH_CONTEXT,
  assertWriteRole,
} from "./auth-context.js";
