import { z } from "zod";

/**
 * AI 模型槽位共享契约（契约 06 §2.5 / ADR-051）：
 * - 按任务分配 OpenAI-Compatible 端点，密钥仅以 `${VAR}` 指向实际密钥的环境变量名，
 *   绝不落明文；单任务留空即关闭该任务；
 * - 解析实现归后续 Agent-Server（`domains/ai/model-config.ts`），此处只落纯函数与
 *   Schema（零 I/O，可直接被 HTTP / MCP / LLM 三处共享契约复用）。
 */

// --- AI 任务槽位（v3.10 W2 收口为 2 槽位：对话模型 chat + 向量模型 embedding） ---

export const AI_TASKS = ["chat", "embedding"] as const;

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
    chat: AiModelEntryViewSchema.optional(),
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
      chat: AiModelEntryPatchSchema.nullable().optional(),
      embedding: AiModelEntryPatchSchema.nullable().optional(),
    })
    .optional(),
  /** v3.10 W2：保存已配置的向量模型后自动启用增量索引；「立即更新」按钮传 true 触发同步。 */
  sync_embedding_now: z.boolean().optional(),
});
export type UpdateAiModelsRequest = z.infer<typeof UpdateAiModelsRequestSchema>;

export const UpdateAiModelsResponseSchema = z.strictObject({
  models: z.array(AiModelSlotSchema),
  ai_models_config: AiModelsConfigViewSchema,
  embedding_index_enabled: z.boolean().optional(),
});
export type UpdateAiModelsResponse = z.infer<typeof UpdateAiModelsResponseSchema>;

function readEnvSlotByPrefix(
  prefix: string,
  env: Record<string, string | undefined>,
): Readonly<{ baseUrl: string; model: string; apiKeyVar: string }> {
  return {
    baseUrl: (env[`CHEESES_AI_${prefix}_BASE_URL`] ?? "").trim(),
    model: (env[`CHEESES_AI_${prefix}_MODEL`] ?? "").trim(),
    apiKeyVar: (env[`CHEESES_AI_${prefix}_API_KEY_VAR`] ?? "").trim(),
  };
}

/**
 * 纯函数：从环境变量记录解析一个任务槽位的脱敏视图（零 I/O，可测试）。
 * `chat` 槽位优先读取 `CHEESES_AI_CHAT_*`，若 `base_url` 与 `model` 均为空，
 * 保守回落至 `CHEESES_AI_SUMMARY_*` 再至 `CHEESES_AI_DISCOVERY_*` 以兼容既有 `.env`。
 */
export function resolveAiModelSlotFromEnv(
  task: AiTask,
  env: Record<string, string | undefined>,
): AiModelSlot {
  let resolved = readEnvSlotByPrefix(task.toUpperCase(), env);
  if (task === "chat" && resolved.baseUrl.length === 0 && resolved.model.length === 0) {
    const summary = readEnvSlotByPrefix("SUMMARY", env);
    const discovery = readEnvSlotByPrefix("DISCOVERY", env);
    if (summary.baseUrl.length > 0 && summary.model.length > 0) {
      resolved = summary;
    } else if (discovery.baseUrl.length > 0 && discovery.model.length > 0) {
      resolved = discovery;
    } else if (summary.baseUrl.length > 0 || summary.model.length > 0) {
      resolved = summary;
    } else if (discovery.baseUrl.length > 0 || discovery.model.length > 0) {
      resolved = discovery;
    }
  }
  const { baseUrl, model, apiKeyVar } = resolved;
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
