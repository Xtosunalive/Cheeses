import { z } from "zod";

/**
 * AI 模型槽位共享契约（契约 06 §2.5 / ADR-051）：
 * - 按任务分配 OpenAI-Compatible 端点，密钥仅以 `${VAR}` 指向实际密钥的环境变量名，
 *   绝不落明文；单任务留空即关闭该任务；
 * - 解析实现归后续 Agent-Server（`domains/ai/model-config.ts`），此处只落纯函数与
 *   Schema（零 I/O，可直接被 HTTP / MCP / LLM 三处共享契约复用）。
 */

// --- ontology.yaml#ai_preferences（契约 06 §2.1，1.0 新增可选块，省略取默认值） ---

export const AiPreferencesSchema = z.strictObject({
  enable_synonym_clustering: z.boolean().optional().default(true),
  enable_relation_candidates: z.boolean().optional().default(true),
  discovery_prompt_prefix: z.string().optional().default(""),
  wiki_prompt_prefix: z.string().optional().default(""),
});

export type AiPreferences = z.infer<typeof AiPreferencesSchema>;

export const DEFAULT_AI_PREFERENCES: AiPreferences = {
  enable_synonym_clustering: true,
  enable_relation_candidates: true,
  discovery_prompt_prefix: "",
  wiki_prompt_prefix: "",
};

// --- AI 任务槽位 ---

export const AI_TASKS = ["discovery", "clustering", "wiki", "embedding"] as const;

export const AiTaskSchema = z.enum(AI_TASKS);
export type AiTask = z.infer<typeof AiTaskSchema>;

/** `CHEESES_AI_TIMEOUT_MS` 缺省值（契约 06 §2.5）。 */
export const DEFAULT_AI_TIMEOUT_MS = 60000;

/** 每个任务槽位对应的 `.env` 键名（唯一真身，boot/Agent-Server 共用，禁止散写字面量）。 */
export const AI_MODEL_ENV_KEYS: Record<
  AiTask,
  Readonly<{ base_url: string; model: string; api_key_var: string }>
> = Object.fromEntries(
  AI_TASKS.map((task) => [
    task,
    {
      base_url: `CHEESES_AI_${task.toUpperCase()}_BASE_URL`,
      model: `CHEESES_AI_${task.toUpperCase()}_MODEL`,
      api_key_var: `CHEESES_AI_${task.toUpperCase()}_API_KEY_VAR`,
    },
  ]),
) as Record<AiTask, Readonly<{ base_url: string; model: string; api_key_var: string }>>;

export const AI_TIMEOUT_ENV_KEY = "CHEESES_AI_TIMEOUT_MS";

export const AiModelSourceSchema = z.enum(["ui_override", "ui_default", "env", "none"]);
export type AiModelSource = z.infer<typeof AiModelSourceSchema>;

/** 单个模型槽位的脱敏视图（`GET /api/ai/status` / 连通测试共用；0 明文密钥）。 */
export const AiModelSlotSchema = z.strictObject({
  task: AiTaskSchema,
  base_url: z.string(),
  model: z.string(),
  /** 指向实际密钥的环境变量名（非密钥本体），空串表示未配置或使用页面 0600 密钥。 */
  api_key_var: z.string(),
  /** 当前是否已配置非空密钥。 */
  api_key_configured: z.boolean(),
  /** base_url + model 均非空才算启用；留空即关闭该任务（纯 .env 模式绝不静默回落）。 */
  enabled: z.boolean(),
  /** ADR-058：生效来源（页面按任务覆盖 / 页面统一模型 / .env 环境变量 / 未配置）。 */
  source: AiModelSourceSchema.optional(),
  /** ADR-058：密钥脱敏回显（如 `sk-••••1234`，永不回传明文）。 */
  api_key_masked: z.string().optional(),
});

export type AiModelSlot = z.infer<typeof AiModelSlotSchema>;

/** 密钥脱敏展示（0 明文泄露）：短密钥全遮蔽，长密钥仅保留前 3 位与后 4 位。 */
export function maskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  return `${trimmed.slice(0, 3)}••••••••${trimmed.slice(-4)}`;
}

/** 页面模型配置表单的脱敏视图（统一默认模型 + 可选按任务覆盖，绝不回传明文 api_key）。 */
export const AiModelEntryViewSchema = z.strictObject({
  base_url: z.string(),
  model: z.string(),
  api_key_configured: z.boolean(),
  api_key_masked: z.string(),
});
export type AiModelEntryView = z.infer<typeof AiModelEntryViewSchema>;

export const EmbeddingModelConfigSchema = AiModelEntryViewSchema.extend({});
export type EmbeddingModelConfig = z.infer<typeof EmbeddingModelConfigSchema>;

export const AiModelsConfigViewSchema = z.strictObject({
  default_model: AiModelEntryViewSchema,
  overrides: z.strictObject({
    discovery: AiModelEntryViewSchema.optional(),
    clustering: AiModelEntryViewSchema.optional(),
    wiki: AiModelEntryViewSchema.optional(),
    embedding: EmbeddingModelConfigSchema.optional(),
  }),
});
export type AiModelsConfigView = z.infer<typeof AiModelsConfigViewSchema>;

/** 单条模型配置更新载荷（`api_key` 省略或空串表示保留原密钥，`clear_api_key: true` 清除）。 */
export const AiModelEntryPatchSchema = z.strictObject({
  base_url: z.string().optional(),
  model: z.string().optional(),
  api_key: z.string().optional(),
  clear_api_key: z.boolean().optional(),
});
export type AiModelEntryPatch = z.infer<typeof AiModelEntryPatchSchema>;

export const UpdateAiModelsRequestSchema = z.strictObject({
  default_model: AiModelEntryPatchSchema.optional(),
  overrides: z
    .strictObject({
      discovery: AiModelEntryPatchSchema.nullable().optional(),
      clustering: AiModelEntryPatchSchema.nullable().optional(),
      wiki: AiModelEntryPatchSchema.nullable().optional(),
      embedding: AiModelEntryPatchSchema.nullable().optional(),
    })
    .optional(),
  /** v3.8 W2（AC-R9-17）：按库显式开启/关闭后台向量索引（默认关闭）。 */
  embedding_index_enabled: z.boolean().optional(),
});
export type UpdateAiModelsRequest = z.infer<typeof UpdateAiModelsRequestSchema>;

export const UpdateAiModelsResponseSchema = z.strictObject({
  models: z.array(AiModelSlotSchema),
  ai_models_config: AiModelsConfigViewSchema,
  embedding_index_enabled: z.boolean().optional(),
});
export type UpdateAiModelsResponse = z.infer<typeof UpdateAiModelsResponseSchema>;

/**
 * 纯函数：从环境变量记录解析一个任务槽位的脱敏视图（零 I/O，可测试）。
 * 留空 base_url/model 即视为关闭该槽位（`enabled: false`），绝不静默回落到其他槽位。
 */
export function resolveAiModelSlotFromEnv(
  task: AiTask,
  env: Record<string, string | undefined>,
): AiModelSlot {
  const keys = AI_MODEL_ENV_KEYS[task];
  const baseUrl = (env[keys.base_url] ?? "").trim();
  const model = (env[keys.model] ?? "").trim();
  const apiKeyVar = (env[keys.api_key_var] ?? "").trim();
  const apiKeyConfigured = apiKeyVar.length > 0 && (env[apiKeyVar] ?? "").trim().length > 0;
  return {
    task,
    base_url: baseUrl,
    model,
    api_key_var: apiKeyVar,
    api_key_configured: apiKeyConfigured,
    enabled: baseUrl.length > 0 && model.length > 0,
  };
}

/** 纯函数：读取 AI 超时毫秒数（缺省 60000；非法值 fail-closed 返回默认并在调用侧告警）。 */
export function readAiTimeoutMs(env: Record<string, string | undefined>): number {
  const raw = env[AI_TIMEOUT_ENV_KEY]?.trim();
  if (!raw) {
    return DEFAULT_AI_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_AI_TIMEOUT_MS;
}
