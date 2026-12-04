import {
  AI_MODEL_ENV_KEYS,
  AI_TASKS,
  type AiModelSlot,
  type AiTask,
  readAiTimeoutMs,
  resolveAiModelSlotFromEnv,
} from "@cheeses/shared";

/**
 * 模型槽位配置解析（契约 06 §2.5 / ADR-051）：**每次请求时**现读进程 env
 * （绝不 boot 期缓存——隔离 E2E 靠进程 env 注入），密钥仅以 `${VAR}` 变量名
 * 回显（0 明文）。单任务留空即关闭该槽位，绝不静默回落其他槽位。
 */

/** 每次调用现读 env：三个任务槽位的脱敏视图。 */
export function resolveAiModelSlots(env: NodeJS.ProcessEnv = process.env): AiModelSlot[] {
  return AI_TASKS.map((task) => resolveAiModelSlotFromTask(task, env));
}

/** 每次调用现读 env：单任务槽位脱敏视图。 */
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
 * 配置错（端点错误）同样按键位指引排查，绝不暴露密钥本体）。
 */
export function describeSlotConfigGap(slot: AiModelSlot): string[] {
  const keys = AI_MODEL_ENV_KEYS[slot.task];
  const missing: string[] = [];
  if (slot.base_url.length === 0) {
    missing.push(keys.base_url);
  }
  if (slot.model.length === 0) {
    missing.push(keys.model);
  }
  if (!slot.api_key_configured) {
    missing.push(
      slot.api_key_var.length > 0
        ? `${keys.api_key_var}（${slot.api_key_var} 未配置非空密钥）`
        : keys.api_key_var,
    );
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
