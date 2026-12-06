import { z } from "zod";
import { AiPreferencesSchema } from "./ai-models.js";
import {
  DOMAIN_COLORS,
  LEGACY_DOMAIN_COLOR_MAP,
  MAX_SUMMARY_LENGTH,
  RELATION_TYPES,
  RELATION_TYPE_KEY_PATTERN,
  SPEC_VERSION,
} from "./constants.js";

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
  certification: CertificationSchema,
  ontology_version: z.number().int().min(1),
  properties: PropertiesSchema.default({}),
  evidence: z.array(EvidenceSchema).default([]),
  lifecycle: LifecycleSchema.optional().default("active"),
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
  evidence: z.array(EvidenceSchema),
  certification: CertificationSchema,
  format_status: FormatStatusSchema,
  note_path: z.string(),
  lifecycle: LifecycleSchema,
  ontology_version: z.number().int().min(0),
});

export type Concept = z.infer<typeof ConceptSchema>;

export const PendingConceptOriginSchema = z.enum(["wikilink", "llm_discovery", "manual_selection"]);
export type PendingConceptOrigin = z.infer<typeof PendingConceptOriginSchema>;

/**
 * 运行态 pending 候选（AST 双链 / LLM 发现统一承载，契约 06 §5.1）：
 * `origin` 缺省 `"wikilink"`（旧库与既有发现器零改动兼容）；`llm_discovery` 行由 M9
 * 管线显式标注并关联 `ai_runs.run_id`（M9 扩列：draft_summary / draft_properties /
 * suggested_domain_id 仅 LLM 候选携带，wikilink 行保持缺省空值）。类型取 z.input：
 * 构造侧 origin 与 M9 扩列字段均可省略。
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
  /** LLM 候选的归域建议（仅建议，落盘域归属仍由确认动作裁决）。 */
  suggested_domain_id: z.string().optional().default(""),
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
});

export type Relation = z.infer<typeof RelationSchema>;

// --- Auxiliary & Extension Slots (0.2 / 1.0 seams) ---

/** 知识域颜色：6 色枚举，旧库 "blue"/"purple" 在解析期自动映射为 "sky"/"violet"。 */
export const DomainColorSchema = z.preprocess((raw) => {
  if (typeof raw === "string") {
    const legacy = LEGACY_DOMAIN_COLOR_MAP[raw.trim().toLowerCase()];
    if (legacy) {
      return legacy;
    }
  }
  return raw;
}, z.enum(DOMAIN_COLORS).optional().default("sky"));

/**
 * 生长型逻辑知识域（ADR-049，契约 06 §2.1；`v1.3` 起按 ADR-073 回归纯语义主题空间）：
 * 废除物理目录互斥，按 `match_tags[]`（匹配概念 tags 与原文 source_tags[]）+ 概念归属 +
 * 可选 `linked_doc_ids / linked_dir_prefixes` 多维多对多关联；零安全职责——云端 AI 加工
 * 与 MCP 暴露边界唯一由 `ontology.yaml#access_policy` 声明。
 * `ai_accessible` 已于 `v1.3` 废弃：仅保留旧库只读兼容解析（读取 1.2 及更早真身不报错），
 * 新写盘不再产出该字段（首次经 `Command` 写盘时由服务端原子清理）。
 */
export const DomainSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  color: DomainColorSchema,
  /** v1.3 废弃（ADR-073）：旧库只读兼容可选字段，写盘不再产出。 */
  ai_accessible: z.boolean().optional(),
  match_tags: z.array(z.string().min(1)).default([]),
  linked_doc_ids: z.array(z.string().min(1)).default([]),
  linked_dir_prefixes: z.array(z.string().min(1)).default([]),
});

export type Domain = z.infer<typeof DomainSchema>;

// --- v1.3 独立访问策略（ADR-073，契约 06 §2.1：默认全空 Fail-Closed，与知识域正交解耦） ---

/**
 * 云端 AI 加工白名单（`access_policy.ai_processing`）：允许云端后台语义编译与前台免确认
 * AI 发现的目录前缀 / 显式单文档清单。默认全空 Fail-Closed。
 */
export const AiProcessingPolicySchema = z.strictObject({
  allowed_dir_prefixes: z.array(z.string().min(1)).default([]),
  allowed_doc_ids: z.array(z.string().min(1)).default([]),
});
export type AiProcessingPolicy = z.infer<typeof AiProcessingPolicySchema>;

/**
 * MCP 暴露白名单（`access_policy.mcp_exposure`）：允许本机 MCP 暴露已确认概念的
 * 非默认自定义知识域 ID 列表。默认全空 Fail-Closed。
 */
export const McpExposurePolicySchema = z.strictObject({
  allowed_domain_ids: z.array(z.string().min(1)).default([]),
});
export type McpExposurePolicy = z.infer<typeof McpExposurePolicySchema>;

/**
 * `ontology.yaml#access_policy`（v1.3 新增独立顶级块，ADR-073）：云端 AI 加工边界
 * （`ai_processing`）与 MCP 概念暴露边界（`mcp_exposure`）正交分离。
 * 在 `OntologyFileSchema` 上保持 optional：缺省即「旧库待保守迁移」信号，
 * 是否经内存派生兼容态由服务端 `Loader`（Agent-Server）裁决，共享层不擅自补默认值。
 */
export const AccessPolicySchema = z.strictObject({
  ai_processing: AiProcessingPolicySchema.prefault({}),
  mcp_exposure: McpExposurePolicySchema.prefault({}),
});
export type AccessPolicy = z.infer<typeof AccessPolicySchema>;

export const RuleSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  search_term: z.string().min(1),
});

export type Rule = z.infer<typeof RuleSchema>;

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

// --- ontology.yaml governance config entries (ADR-039 / contract 06 §2.1) ---

/** 标签色板条目（`ontology.yaml#tags`）。`0.2` 仅解析兼容，行为落地归 `M6`。 */
export const TagDefSchema = z.strictObject({
  name: z.string().min(1),
  color: z.string().optional(),
  description: z.string().optional(),
});
export type TagDef = z.infer<typeof TagDefSchema>;

/**
 * 外部只读文档源定义（`ontology.yaml#source_roots`）。真身与 Git 仅存逻辑别名，
 * 本机绝对路径独存 `.gitignore` 的 `.cheeses/local-mounts.yaml`（ADR-039）。
 * `0.2` 仅解析兼容，外部挂载行为归 `1.1+`；`read_only` 恒为 `true`。
 */
export const SourceRootDefSchema = z.strictObject({
  id: z.string().min(1),
  display_name: z.string().min(1),
  read_only: z.literal(true).optional().default(true),
});
export type SourceRootDef = z.infer<typeof SourceRootDefSchema>;

/**
 * 目录黑名单条目（`ontology.yaml#ignore_paths`）。`0.2` 唯一落地行为的治理配置：
 * 系统硬排除叠加用户配置（EC-05），`VAL-06` 禁 `..` 穿越与覆盖系统硬排除目录。
 */
export const IgnorePathEntrySchema = z.strictObject({
  source_root: z.string().min(1).default("default"),
  path_prefix: z.string().min(1),
  added_at: z.string().optional(),
});
export type IgnorePathEntry = z.infer<typeof IgnorePathEntrySchema>;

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
  relation_types: z.array(RelationTypeDefSchema).min(1),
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

/**
 * `decisions.yaml` 永久驳回条目（契约 06 §2.2）：`kind` 省略默认 `"concept"`（旧库兼容）。
 * 概念驳回绑定 `(document_id, document_hash)`；关系驳回仅凭指纹
 * `relation:<src>|<type>|<tgt>` 永不复活（两文档字段可缺省）。
 */
export const DecisionEntrySchema = z.strictObject({
  kind: z.enum(["concept", "relation"]).optional().default("concept"),
  fingerprint: z.string().min(1),
  document_id: z.string().min(1).optional(),
  document_hash: z.string().min(1).optional(),
  rejected_at: z.string().min(1),
});

export type DecisionEntry = z.infer<typeof DecisionEntrySchema>;

export const DecisionsFileSchema = z.strictObject({
  spec_version: SpecVersionSchema,
  decisions: z.array(DecisionEntrySchema).default([]),
});

export type DecisionsFile = z.infer<typeof DecisionsFileSchema>;

// --- 1.0 Auth Context（ADR-050）：真身定义于 ./auth-context.js，此处向后兼容再导出 ---

export {
  type AuthContext,
  AI_CONSUMER_AUTH_CONTEXT,
  LOCAL_OWNER_AUTH_CONTEXT,
  assertWriteRole,
} from "./auth-context.js";
