import { z } from "zod";
import { SummaryConsentSchema } from "./summary.js";

/**
 * `.cheeses/local-security.json` 本机私有安全配置 Schema（契约 06 §2.4，ADR-050）：
 * - MCP 随机 Bearer 令牌（32 字节 hex，首次启动生成）；
 * - 结构化 PII 策略（总开关 / 处置模式 / 4 项内置规则 / 自定义敏感项 / 误报白名单）；
 * - 审计保留天数（1–3650）。
 * 全文件 `.strict()` 校验；本机私有运行层，强制 `.gitignore`，POSIX 权限 `0600`（Windows 依赖用户目录 ACL）。
 */

export const LOCAL_SECURITY_SCHEMA_VERSION = 1 as const;
export const AUDIT_RETENTION_MIN_DAYS = 1;
export const AUDIT_RETENTION_MAX_DAYS = 3650;
/** 首次启动生成的 MCP Bearer 令牌字节数（hex 编码后 64 字符）。 */
export const MCP_BEARER_TOKEN_BYTES = 32;

export const PiiModeSchema = z.enum(["redact_and_restore", "skip_document"]);
export type PiiMode = z.infer<typeof PiiModeSchema>;

export const PiiMatchTypeSchema = z.enum(["exact", "regex"]);
export type PiiMatchType = z.infer<typeof PiiMatchTypeSchema>;

export const PiiBuiltinCategoriesSchema = z.strictObject({
  api_key: z.boolean(),
  cn_id_card: z.boolean(),
  cn_phone: z.boolean(),
  email: z.boolean(),
});
export type PiiBuiltinCategories = z.infer<typeof PiiBuiltinCategoriesSchema>;

export const PiiCustomItemSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  match_type: PiiMatchTypeSchema,
  pattern: z.string().min(1),
  placeholder: z.string().min(1),
  enabled: z.boolean(),
});
export type PiiCustomItem = z.infer<typeof PiiCustomItemSchema>;

/**
 * v3.7 W3（ADR-122 / AC-R13-07）：自动整理新笔记的持续许可记录。
 * 存 `local-security.json` 可选字段（缺失即未开启，默认关），本机私有 0600 原子更新；
 * 绑定库实例（文件本身按库隔离）、本人（user/account）、模型去向与摘要（实际端点含
 * 大小写路径）、授权代次与库运行态代次（切库即失效）、范围快照（本机独立目录前缀或
 * 云端允许范围快照；送模前另与实时白名单取交集）。撤销保留原记录仅置 `enabled=false`
 * 供审计；重新开启生成新 `generation`。
 */
export const EvidenceOrganizeConsentSchema = z.strictObject({
  enabled: z.boolean(),
  destination: z.enum(["local_loopback", "cloud_api"]),
  /** 授权时的实际模型端点（保留大小写与路径；重查时与当前端点逐字比较）。 */
  endpoint: z.string().min(1),
  /** 授权时模型摘要（computeDiscoveryModelFingerprint 口径）；换模型即持久作废。 */
  model_digest: z.string().min(1),
  granted_at: z.string().min(1),
  /** 许可代次：每次显式开启自增；排队与在途任务按代次核对，代次变化一律失效。 */
  generation: z.number().int().min(1),
  /** 授权时库运行态代次；切库（A→B→A 含在内）后运行态代次前移即失效。 */
  epoch: z.number().int().min(0),
  granted_by: z.string().min(1),
  granted_account: z.string().min(1),
  /** 本机去向：独立规范目录前缀（绝不写入云端白名单）。 */
  local_dir_prefixes: z.array(z.string()).default([]),
  /** 云端去向：授权时允许范围快照（送模前与实时白名单取交集）。 */
  cloud_dir_prefixes: z.array(z.string()).default([]),
  cloud_doc_ids: z.array(z.string()).default([]),
});
export type EvidenceOrganizeConsent = z.infer<typeof EvidenceOrganizeConsentSchema>;

export const PiiOrgDerivedFieldsSchema = z.strictObject({
  name: z.boolean().default(true),
  alias: z.boolean().default(true),
  phone: z.boolean().default(true),
  email: z.boolean().default(true),
});
export type PiiOrgDerivedFields = z.infer<typeof PiiOrgDerivedFieldsSchema>;

export const PiiOrgDirectoryItemSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  match_type: z.literal("exact"),
  pattern: z.string().min(1),
  placeholder: z.string().min(1),
  source: z.literal("org_directory"),
  field: z.enum(["name", "alias", "phone", "email"]),
  enabled: z.boolean(),
});
export type PiiOrgDirectoryItem = z.infer<typeof PiiOrgDirectoryItemSchema>;

export const PiiConfigSchema = z.strictObject({
  enabled_for_cloud: z.boolean(),
  mode: PiiModeSchema,
  builtin_categories: PiiBuiltinCategoriesSchema,
  custom_items: z.array(PiiCustomItemSchema).default([]),
  allowlist: z.array(z.string()).default([]),
  /** v2.0（ADR-089）：组织主数据自动派生只读 PII 词源字段开关与词条（禁止人工直接改）。 */
  org_derived_fields: PiiOrgDerivedFieldsSchema.optional(),
  org_directory_items: z.array(PiiOrgDirectoryItemSchema).optional(),
});
export type PiiConfig = z.infer<typeof PiiConfigSchema>;

export const StoredAiModelEntrySchema = z.strictObject({
  base_url: z.string(),
  model: z.string(),
  api_key: z.string(),
});
export type StoredAiModelEntry = z.infer<typeof StoredAiModelEntrySchema>;

export const StoredAiModelsConfigSchema = z.strictObject({
  default_model: StoredAiModelEntrySchema.optional(),
  overrides: z
    .strictObject({
      discovery: StoredAiModelEntrySchema.optional(),
      embedding: StoredAiModelEntrySchema.optional(),
      summary: StoredAiModelEntrySchema.optional(),
    })
    .optional()
    .default({}),
});
export type StoredAiModelsConfig = z.infer<typeof StoredAiModelsConfigSchema>;

export const LocalSecurityFileSchema = z.strictObject({
  schema_version: z.literal(LOCAL_SECURITY_SCHEMA_VERSION),
  mcp_bearer_token: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "MCP Bearer 令牌必须为 32 字节（64 位 hex 字符）"),
  pii: PiiConfigSchema,
  audit_retention_days: z
    .number()
    .int()
    .min(AUDIT_RETENTION_MIN_DAYS)
    .max(AUDIT_RETENTION_MAX_DAYS),
  /** ADR-058：页面级 AI 模型配置（统一默认模型 + 可选按任务覆盖，0600 私有存储、永不入 Git）。 */
  ai_models: StoredAiModelsConfigSchema.optional(),
  /** 会话 Cookie HMAC 签名密钥（未显式配 CHEESES_SESSION_SECRET 时自动持久化，重启不丢登录态）。 */
  session_secret: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "会话签名密钥必须为 32 字节（64 位 hex 字符）")
    .optional(),
  /** v3.7 W3：自动整理持续许可（ADR-122；缺失即默认关）。 */
  evidence_auto_organize: EvidenceOrganizeConsentSchema.optional(),
  /** 库运行态代次：切库时前移（初始运行态不前移，重启保持持续许可）。 */
  evidence_consent_epoch: z.number().int().min(0).optional(),
  /** v3.8 W2/W3（AC-R9-17 / UI-R9-04）：按库显式开启后台向量化与增量索引（默认关闭）。 */
  embedding_index_enabled: z.boolean().optional(),
  /** v3.8 W3：L0/L1/L2 增量摘要持续许可（ADR-122；缺失即默认关）。 */
  summary_auto_generate: SummaryConsentSchema.optional(),
  /** 摘要许可库运行态代次：切库时前移。 */
  summary_consent_epoch: z.number().int().min(0).optional(),
});

export type LocalSecurityFile = z.infer<typeof LocalSecurityFileSchema>;

/** 首次启动生成的默认安全配置（契约 06 §2.4 示例值；保留天数默认 90）。 */
export function createDefaultLocalSecurityFile(mcpBearerToken: string): LocalSecurityFile {
  return {
    schema_version: LOCAL_SECURITY_SCHEMA_VERSION,
    mcp_bearer_token: mcpBearerToken,
    pii: {
      enabled_for_cloud: true,
      mode: "redact_and_restore",
      builtin_categories: {
        api_key: true,
        cn_id_card: true,
        cn_phone: true,
        email: true,
      },
      custom_items: [],
      allowlist: [],
      org_directory_items: [],
    },
    audit_retention_days: 90,
  };
}

/** 令牌脱敏展示（契约 07 §1.2 卡片2 `chs_••••••••••••8f2a` 形态，供设置页复制前的展示）。 */
export function maskBearerToken(token: string): string {
  if (token.length <= 4) {
    return "••••";
  }
  return `${token.slice(0, 4)}••••••••••••${token.slice(-4)}`;
}
