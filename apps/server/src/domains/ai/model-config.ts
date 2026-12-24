import {
  AI_MODEL_ENV_KEYS,
  AI_TASKS,
  type AiModelEntryView,
  type AiModelSlot,
  type AiModelsConfigView,
  type AiTask,
  type StoredAiModelEntry,
  type StoredAiModelsConfig,
  maskApiKey,
  readAiTimeoutMs,
  resolveAiModelSlotFromEnv,
} from "@cheeses/shared";

/**
 * 模型槽位配置解析（契约 06 §2.5 / ADR-051 / ADR-058）：
 * - 优先级：页面按任务覆盖（0600 local-security.json）→ 页面统一默认模型 → 该任务 `.env`；
 * - 纯 `.env` 模式严格维持「单任务留空即关闭，绝不静默回落其他任务 `.env`」；
 * - 每次请求现读 env 与本机安全文件（绝不 boot 缓存），对外永远只暴露脱敏视图（0 明文密钥）。
 */

export interface EffectiveAiModelConfig {
  readonly slot: AiModelSlot;
  /** 实际密钥本体（仅存在于本次内存调用中，绝不入日志/审计/响应）。 */
  readonly apiKey: string;
}

function toEntryView(entry: StoredAiModelEntry | undefined): AiModelEntryView {
  const baseUrl = entry?.base_url.trim() ?? "";
  const model = entry?.model.trim() ?? "";
  const apiKey = entry?.api_key.trim() ?? "";
  return {
    base_url: baseUrl,
    model,
    api_key_configured: apiKey.length > 0,
    api_key_masked: maskApiKey(apiKey),
  };
}

/** 页面模型配置表单的脱敏视图（0 明文密钥）。 */
export function toAiModelsConfigView(stored: StoredAiModelsConfig | undefined): AiModelsConfigView {
  const overrides: AiModelsConfigView["overrides"] = {};
  for (const task of AI_TASKS) {
    const entry = stored?.overrides?.[task];
    if (entry && (entry.base_url.trim() || entry.model.trim() || entry.api_key.trim())) {
      overrides[task] = toEntryView(entry);
    }
  }
  return {
    default_model: toEntryView(stored?.default_model),
    overrides,
  };
}

/** 判断模型接口是否指向本机回环地址（如本地 Ollama，允许无 API Key 调用）。 */
export function isLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/** 按 ADR-058 优先级解析单任务生效配置（页面按任务覆盖 → 页面统一模型 → 该任务 .env）。 */
export function resolveEffectiveModelConfig(
  task: AiTask,
  stored?: StoredAiModelsConfig,
  env: NodeJS.ProcessEnv = process.env,
): EffectiveAiModelConfig {
  const override = stored?.overrides?.[task];
  if (override && (override.base_url.trim().length > 0 || override.model.trim().length > 0)) {
    const baseUrl = override.base_url.trim();
    const model = override.model.trim();
    const apiKey = override.api_key.trim();
    return {
      slot: {
        task,
        base_url: baseUrl,
        model,
        api_key_var: "",
        api_key_configured: apiKey.length > 0,
        api_key_masked: maskApiKey(apiKey),
        enabled: baseUrl.length > 0 && model.length > 0,
        source: "ui_override",
      },
      apiKey,
    };
  }

  // 独立 embedding 槽位绝不静默回落到通用对话 default_model（ADR-127）
  const def = task === "embedding" ? undefined : stored?.default_model;
  if (def && def.base_url.trim().length > 0 && def.model.trim().length > 0) {
    const baseUrl = def.base_url.trim();
    const model = def.model.trim();
    const apiKey = def.api_key.trim();
    return {
      slot: {
        task,
        base_url: baseUrl,
        model,
        api_key_var: "",
        api_key_configured: apiKey.length > 0,
        api_key_masked: maskApiKey(apiKey),
        enabled: true,
        source: "ui_default",
      },
      apiKey,
    };
  }

  const envSlot = resolveAiModelSlotFromEnv(task, env);
  const envKey = envSlot.api_key_var.length > 0 ? (env[envSlot.api_key_var] ?? "").trim() : "";
  return {
    slot: {
      ...envSlot,
      source: envSlot.enabled ? "env" : "none",
      ...(envKey.length > 0 ? { api_key_masked: maskApiKey(envKey) } : {}),
    },
    apiKey: envKey,
  };
}

/** 三个任务槽位的脱敏视图（优先页面配置，兼容 .env）。 */
export function resolveAiModelSlotsWithStorage(
  stored?: StoredAiModelsConfig,
  env: NodeJS.ProcessEnv = process.env,
): AiModelSlot[] {
  return AI_TASKS.map((task) => resolveEffectiveModelConfig(task, stored, env).slot);
}

/** 每次调用现读 env：三个任务槽位的脱敏视图（向后兼容纯 env 调用）。 */
export function resolveAiModelSlots(env: NodeJS.ProcessEnv = process.env): AiModelSlot[] {
  return AI_TASKS.map((task) => resolveAiModelSlotFromTask(task, env));
}

/** 每次调用现读 env：单任务槽位脱敏视图（向后兼容纯 env 调用）。 */
export function resolveAiModelSlotFromTask(
  task: AiTask,
  env: NodeJS.ProcessEnv = process.env,
): AiModelSlot {
  return resolveAiModelSlotFromEnv(task, env);
}

/** 每次调用现读 env：AI 超时毫秒（缺省/非法回落 60000，由 shared 纯函数裁定）。 */
export function resolveAiTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return readAiTimeoutMs(env);
}

/**
 * 槽位未就绪的缺失键位清单（`POST /api/ai/models/test` 未配置形态的明确报错文案；
 * 绝不暴露密钥本体）。
 */
export function describeSlotConfigGap(slot: AiModelSlot): string[] {
  const keys = AI_MODEL_ENV_KEYS[slot.task];
  const isUiSource = slot.source === "ui_default" || slot.source === "ui_override";
  const missing: string[] = [];
  if (slot.base_url.length === 0) {
    missing.push(isUiSource ? "接口地址（Base URL）" : keys.base_url);
  }
  if (slot.model.length === 0) {
    missing.push(isUiSource ? "模型名称（Model）" : keys.model);
  }
  if (!slot.api_key_configured && !isLoopbackBaseUrl(slot.base_url)) {
    if (isUiSource) {
      missing.push("API Key");
    } else {
      missing.push(
        slot.api_key_var.length > 0
          ? `${keys.api_key_var}（${slot.api_key_var} 未配置非空密钥）`
          : keys.api_key_var,
      );
    }
  }
  return missing;
}

/** 脱敏 provider 展示：仅端点主机（scheme+host+port），不含 path/query/密钥。 */
export function aiProviderDisplay(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    return parsed.host;
  } catch {
    return "";
  }
}
