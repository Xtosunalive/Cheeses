import fs from "node:fs";
import path from "node:path";
import { AI_MODEL_ENV_KEYS, createDefaultLocalSecurityFile } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import {
  aiProviderDisplay,
  describeSlotConfigGap,
  resolveAiModelSlotFromTask,
  resolveAiModelSlots,
  resolveAiTimeoutMs,
  resolveEffectiveModelConfig,
} from "../../../src/domains/ai/index.js";

/**
 * 模型槽位配置解析镜像单测（ADR-051，契约 06 §2.5）：每次现读 env（不缓存）、
 * 留空即关闭（绝不静默回落）、密钥仅以 ${VAR} 变量名回显（0 明文）。
 */

const CHAT_KEYS = AI_MODEL_ENV_KEYS.chat;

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
    expect(slots.map((s) => s.task)).toEqual(["chat", "embedding"]);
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
      [CHAT_KEYS.base_url]: "https://api.example.com/v1",
      [CHAT_KEYS.model]: "example-model",
      [CHAT_KEYS.api_key_var]: "MY_SECRET_KEY",
      MY_SECRET_KEY: "sk-secret-value-should-never-leak",
    };
    const slot = resolveAiModelSlotFromTask("chat", env);
    expect(slot.enabled).toBe(true);
    expect(slot.api_key_configured).toBe(true);
    expect(slot.api_key_var).toBe("MY_SECRET_KEY");
    expect(JSON.stringify(slot)).not.toContain("sk-secret-value-should-never-leak");
  });

  it("留空 base_url/model 即关闭该任务（部分配置 enabled=false，绝不静默回落）", () => {
    const env: Record<string, string | undefined> = {
      [CHAT_KEYS.base_url]: "https://api.example.com/v1",
      // model 留空
    };
    expect(resolveAiModelSlotFromTask("chat", env).enabled).toBe(false);
  });

  it("api_key_var 指向的变量为空时 api_key_configured=false", () => {
    const env: Record<string, string | undefined> = {
      [CHAT_KEYS.base_url]: "https://api.example.com/v1",
      [CHAT_KEYS.model]: "m",
      [CHAT_KEYS.api_key_var]: "EMPTY_KEY",
      EMPTY_KEY: "   ",
    };
    const slot = resolveAiModelSlotFromTask("chat", env);
    expect(slot.enabled).toBe(true);
    expect(slot.api_key_configured).toBe(false);
  });

  it("每次调用现读进程 env（先未配置后注入，同进程两次结果不同）", () => {
    expect(resolveAiModelSlotFromTask("chat").enabled).toBe(false);
    setEnv(CHAT_KEYS.base_url, "http://127.0.0.1:9/v1");
    setEnv(CHAT_KEYS.model, "m");
    expect(resolveAiModelSlotFromTask("chat").enabled).toBe(true);
  });

  it("resolveEffectiveModelConfig: chat 回落 default_model，embedding 绝不回落 default_model", () => {
    const stored = {
      default_model: {
        base_url: "https://api.example.com/v1",
        model: "gpt-4o-mini",
        api_key: "sk-default",
      },
      overrides: {},
    };
    const chat = resolveEffectiveModelConfig("chat", stored, {});
    expect(chat.slot.enabled).toBe(true);
    expect(chat.slot.source).toBe("ui_default");
    expect(chat.slot.model).toBe("gpt-4o-mini");

    const embedding = resolveEffectiveModelConfig("embedding", stored, {});
    expect(embedding.slot.enabled).toBe(false);
    expect(embedding.slot.source).toBe("none");
  });
});

describe("describeSlotConfigGap / aiProviderDisplay / resolveAiTimeoutMs", () => {
  it("缺失键位文案明确报出 env 键名（绝不暴露密钥值）", () => {
    const missing = describeSlotConfigGap(resolveAiModelSlotFromTask("chat", {}));
    expect(missing).toContain(AI_MODEL_ENV_KEYS.chat.base_url);
    expect(missing).toContain(AI_MODEL_ENV_KEYS.chat.model);
    expect(missing).toContain(AI_MODEL_ENV_KEYS.chat.api_key_var);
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

describe("LocalSecurityManager legacy ai_models.overrides compatibility", () => {
  it("promotes overrides.summary to default_model when default_model is empty", () => {
    const vault = createTempVault("cheeses-sec-promote-");
    const cheesesDir = path.join(vault.realDir, ".cheeses");
    fs.mkdirSync(cheesesDir, { recursive: true });
    const baseSec = createDefaultLocalSecurityFile(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    fs.writeFileSync(
      path.join(cheesesDir, "local-security.json"),
      JSON.stringify(
        {
          ...baseSec,
          ai_models: {
            overrides: {
              summary: {
                base_url: "https://summary.example.com/v1",
                model: "gpt-4o-mini",
                api_key: "sk-summary",
              },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const mgr = new LocalSecurityManager(vault.realDir);
    const loaded = mgr.load();
    expect(loaded.ai_models?.default_model).toEqual({
      base_url: "https://summary.example.com/v1",
      model: "gpt-4o-mini",
      api_key: "sk-summary",
    });
    expect("summary" in (loaded.ai_models?.overrides ?? {})).toBe(false);
  });

  it("preserves legacy overrides.summary/discovery on unrelated writes when default_model is present, and removes them on explicit updateAiModels", () => {
    const vault = createTempVault("cheeses-sec-preserve-");
    const cheesesDir = path.join(vault.realDir, ".cheeses");
    fs.mkdirSync(cheesesDir, { recursive: true });
    const secPath = path.join(cheesesDir, "local-security.json");
    const baseSec = createDefaultLocalSecurityFile(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const legacySummary = {
      base_url: "https://summary.example.com/v1",
      model: "gpt-4o-mini",
      api_key: "sk-summary",
    };
    const legacyDiscovery = {
      base_url: "https://discovery.example.com/v1",
      model: "qwen-plus",
      api_key: "sk-discovery",
    };
    fs.writeFileSync(
      secPath,
      JSON.stringify(
        {
          ...baseSec,
          ai_models: {
            default_model: {
              base_url: "https://default.example.com/v1",
              model: "gpt-4o",
              api_key: "sk-default",
            },
            overrides: {
              summary: legacySummary,
              discovery: legacyDiscovery,
              embedding: {
                base_url: "https://embed.example.com/v1",
                model: "text-embedding-3-small",
                api_key: "sk-embed",
              },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const mgr = new LocalSecurityManager(vault.realDir);
    const loaded = mgr.load();
    expect(loaded.ai_models?.default_model?.model).toBe("gpt-4o");
    expect("summary" in (loaded.ai_models?.overrides ?? {})).toBe(false);
    expect("discovery" in (loaded.ai_models?.overrides ?? {})).toBe(false);

    // Unrelated PII update must NOT silently erase overrides.summary / overrides.discovery from disk
    mgr.updatePiiSettings({ enabled_for_cloud: false });
    const diskAfterPii = JSON.parse(fs.readFileSync(secPath, "utf8")) as {
      pii: { enabled_for_cloud: boolean };
      ai_models: { overrides: Record<string, unknown> };
    };
    expect(diskAfterPii.pii.enabled_for_cloud).toBe(false);
    expect(diskAfterPii.ai_models.overrides.summary).toEqual(legacySummary);
    expect(diskAfterPii.ai_models.overrides.discovery).toEqual(legacyDiscovery);
    expect(diskAfterPii.ai_models.overrides.embedding).toBeDefined();

    // Explicit updateAiModels cleanly migrates to the 2-slot schema and removes retired overrides
    mgr.updateAiModels({
      default_model: {
        base_url: "https://default.example.com/v1",
        model: "gpt-4.1",
        api_key: "sk-default",
      },
    });
    const diskAfterExplicit = JSON.parse(fs.readFileSync(secPath, "utf8")) as {
      ai_models: { default_model: { model: string }; overrides: Record<string, unknown> };
    };
    expect(diskAfterExplicit.ai_models.default_model.model).toBe("gpt-4.1");
    expect("summary" in diskAfterExplicit.ai_models.overrides).toBe(false);
    expect("discovery" in diskAfterExplicit.ai_models.overrides).toBe(false);
    expect(diskAfterExplicit.ai_models.overrides.embedding).toBeDefined();
  });
});
