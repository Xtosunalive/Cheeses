import { AI_MODEL_ENV_KEYS } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  aiProviderDisplay,
  describeSlotConfigGap,
  resolveAiModelSlotFromTask,
  resolveAiModelSlots,
  resolveAiTimeoutMs,
} from "../../../src/domains/ai/index.js";

/**
 * 模型槽位配置解析镜像单测（ADR-051，契约 06 §2.5）：每次现读 env（不缓存）、
 * 留空即关闭（绝不静默回落）、密钥仅以 ${VAR} 变量名回显（0 明文）。
 */

const DISCOVERY_KEYS = AI_MODEL_ENV_KEYS.discovery;

/** 记录被改写的 env 键，测试后逐一还原（vitest clearMocks/restoreMocks 已开启）。 */
const touchedEnvKeys: string[] = [];

function setEnv(key: string, value: string | undefined): void {
  if (!touchedEnvKeys.includes(key)) {
    touchedEnvKeys.push(key);
  }
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

afterEach(() => {
  for (const key of touchedEnvKeys.splice(0)) {
    delete process.env[key];
  }
});

describe("resolveAiModelSlots / resolveAiModelSlotFromTask（env 现读解析）", () => {
  it("槽位齐备：全未配置时 enabled=false 且 api_key_configured=false（0 明文回显）", () => {
    const slots = resolveAiModelSlots({});
    expect(slots.map((s) => s.task)).toEqual(["discovery", "embedding", "summary"]);
    for (const slot of slots) {
      expect(slot.enabled).toBe(false);
      expect(slot.api_key_configured).toBe(false);
      expect(slot.base_url).toBe("");
      expect(slot.model).toBe("");
      expect(slot.api_key_var).toBe("");
    }
  });

  it("完整配置启用槽位；密钥本体绝不入解析结果（仅变量名 + configured 布尔）", () => {
    const env: Record<string, string | undefined> = {
      [DISCOVERY_KEYS.base_url]: "https://api.example.com/v1",
      [DISCOVERY_KEYS.model]: "example-model",
      [DISCOVERY_KEYS.api_key_var]: "MY_SECRET_KEY",
      MY_SECRET_KEY: "sk-secret-value-should-never-leak",
    };
    const slot = resolveAiModelSlotFromTask("discovery", env);
    expect(slot.enabled).toBe(true);
    expect(slot.api_key_configured).toBe(true);
    expect(slot.api_key_var).toBe("MY_SECRET_KEY");
    expect(JSON.stringify(slot)).not.toContain("sk-secret-value-should-never-leak");
  });

  it("留空 base_url/model 即关闭该任务（部分配置 enabled=false，绝不静默回落）", () => {
    const env: Record<string, string | undefined> = {
      [DISCOVERY_KEYS.base_url]: "https://api.example.com/v1",
      // model 留空
    };
    expect(resolveAiModelSlotFromTask("discovery", env).enabled).toBe(false);
  });

  it("api_key_var 指向的变量为空时 api_key_configured=false", () => {
    const env: Record<string, string | undefined> = {
      [DISCOVERY_KEYS.base_url]: "https://api.example.com/v1",
      [DISCOVERY_KEYS.model]: "m",
      [DISCOVERY_KEYS.api_key_var]: "EMPTY_KEY",
      EMPTY_KEY: "   ",
    };
    const slot = resolveAiModelSlotFromTask("discovery", env);
    expect(slot.enabled).toBe(true);
    expect(slot.api_key_configured).toBe(false);
  });

  it("每次调用现读进程 env（先未配置后注入，同进程两次结果不同）", () => {
    expect(resolveAiModelSlotFromTask("discovery").enabled).toBe(false);
    setEnv(DISCOVERY_KEYS.base_url, "http://127.0.0.1:9/v1");
    setEnv(DISCOVERY_KEYS.model, "m");
    expect(resolveAiModelSlotFromTask("discovery").enabled).toBe(true);
  });
});

describe("describeSlotConfigGap / aiProviderDisplay / resolveAiTimeoutMs", () => {
  it("缺失键位文案明确报出 env 键名（绝不暴露密钥值）", () => {
    const missing = describeSlotConfigGap(resolveAiModelSlotFromTask("discovery", {}));
    expect(missing).toContain(AI_MODEL_ENV_KEYS.discovery.base_url);
    expect(missing).toContain(AI_MODEL_ENV_KEYS.discovery.model);
    expect(missing).toContain(AI_MODEL_ENV_KEYS.discovery.api_key_var);
    expect(missing.join("；")).not.toMatch(/sk-/i);
  });

  it("provider 脱敏展示仅主机（不含 path/query，非法 URL 返回空串）", () => {
    expect(aiProviderDisplay("https://api.example.com/v1?x=1")).toBe("api.example.com");
    expect(aiProviderDisplay("http://127.0.0.1:8000/v1")).toBe("127.0.0.1:8000");
    expect(aiProviderDisplay("not-a-url")).toBe("");
  });

  it("超时读取：缺省 60000；非法值 fail-closed 回落默认", () => {
    expect(resolveAiTimeoutMs({})).toBe(60000);
    expect(resolveAiTimeoutMs({ CHEESES_AI_TIMEOUT_MS: "1500" })).toBe(1500);
    expect(resolveAiTimeoutMs({ CHEESES_AI_TIMEOUT_MS: "abc" })).toBe(60000);
    expect(resolveAiTimeoutMs({ CHEESES_AI_TIMEOUT_MS: "-5" })).toBe(60000);
  });
});
