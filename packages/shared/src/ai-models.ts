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

export const AI_TASKS = ["discovery", "clustering", "wiki"] as const;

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

/** 单个模型槽位的脱敏视图（`GET /api/ai/status` / 连通测试共用；0 明文密钥）。 */
export const AiModelSlotSchema = z.strictObject({
  task: AiTaskSchema,
  base_url: z.string(),
  model: z.string(),
  /** 指向实际密钥的环境变量名（非密钥本体），空串表示未配置。 */
  api_key_var: z.string(),
  /** 该环境变量当前是否已配置非空密钥。 */
  api_key_configured: z.boolean(),
  /** base_url + model 均非空才算启用；留空即关闭该任务（绝不静默回落）。 */
  enabled: z.boolean(),
});

export type AiModelSlot = z.infer<typeof AiModelSlotSchema>;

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
