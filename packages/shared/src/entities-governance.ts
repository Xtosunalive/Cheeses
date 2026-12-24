import { z } from "zod";
import { DOMAIN_COLORS, LEGACY_DOMAIN_COLOR_MAP } from "./constants.js";
import { PassageExposurePolicySchema } from "./passage-exposure.js";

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
  /** v2.0（ADR-091）：知识域维护者（Domain Steward）用户 ID 列表，缺省 [] 兼容旧库。 */
  steward_user_ids: z.array(z.string().min(1)).optional(),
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
  passage_exposure: PassageExposurePolicySchema.optional(),
});
export type AccessPolicy = z.infer<typeof AccessPolicySchema>;

export const RuleSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  search_term: z.string().min(1),
});

export type Rule = z.infer<typeof RuleSchema>;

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

/**
 * 成员私有材料目录归属条目（`ontology.yaml#member_source_dirs[]`，v2.0 ADR-094）：
 * 按最长目录前缀自动派生文档 `author_user_id`（并锁定 `author_locked = true`）。
 */
export const MemberSourceDirSchema = z.strictObject({
  user_id: z.string().min(1),
  path_prefix: z.string().min(1),
  added_at: z.string().optional(),
});
export type MemberSourceDir = z.infer<typeof MemberSourceDirSchema>;

/**
 * `decisions.yaml` 永久驳回条目（契约 06 §2.2，v3.0 M23 扩展）：`kind` 省略默认 `"concept"`（旧库兼容）。
 * - `concept`：绑定 `(document_id, document_hash)`；
 * - `relation`：仅凭指纹 `relation:<src>|<type>|<tgt>` 永不复活；
 * - `dedupe`：去重候选永久忽略指纹 `dedupe:<refA>|<refB>`；
 * - `relation_suggestion`：建图建议永久忽略指纹 `relation_suggestion:<srcId>|<type>|<tgtId>`。
 */
const DecisionKindSchema = z.enum(["concept", "relation", "dedupe", "relation_suggestion"]);

export const DecisionEntrySchema = z.strictObject({
  kind: DecisionKindSchema.optional().default("concept"),
  fingerprint: z.string().min(1),
  document_id: z.string().min(1).optional(),
  document_hash: z.string().min(1).optional(),
  rejected_at: z.string().min(1),
});

export type DecisionEntry = z.infer<typeof DecisionEntrySchema>;
