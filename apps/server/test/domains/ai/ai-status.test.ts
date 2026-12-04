import { CreateDomainRequestSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { AiService } from "../../../src/domains/ai/index.js";

/**
 * AiService /api 契约镜像单测（ADR-051，契约 07 §2.2）：status 槽位/last_run(null
 * 诚实态)/待处理授权变更计数；连通测试成功与未配置双路径、绝不静默回落、审计写入。
 */

function makeSlotEnv(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  return {
    CHEESES_AI_DISCOVERY_BASE_URL: "http://127.0.0.1:9/v1",
    CHEESES_AI_DISCOVERY_MODEL: "test-model",
    CHEESES_AI_DISCOVERY_API_KEY_VAR: "CHEESES_TEST_DISCOVERY_KEY",
    CHEESES_TEST_DISCOVERY_KEY: "sk-test-do-not-use-000000000000",
    ...overrides,
  };
}

function applyEnv(env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }
}

function clearEnv(env: Record<string, string>): void {
  for (const key of Object.keys(env)) {
    delete process.env[key];
  }
}

describe("AiService.getStatus（M8 诚实态）", () => {
  it("models 三槽位、last_run=null、pending_delta 计数、ai_preferences 缺省", async () => {
    const vault = createTempVault("cheeses-ai-status-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    try {
      const env = makeSlotEnv();
      applyEnv(env);
      const status = ai.getStatus();
      expect(status.models.length).toBe(3);
      expect(status.models.find((m) => m.task === "discovery")?.enabled).toBe(true);
      expect(status.models.find((m) => m.task === "clustering")?.enabled).toBe(false);
      expect(status.last_run).toBeNull(); // M8 期发现管线未上线：null 是诚实态
      expect(status.pending_delta_docs_count).toBe(0);
      expect(status.ai_preferences).toEqual({
        enable_synonym_clustering: true,
        enable_relation_candidates: true,
        discovery_prompt_prefix: "",
        wiki_prompt_prefix: "",
      });
      // 0 明文密钥
      expect(JSON.stringify(status)).not.toContain("sk-test-do-not-use");
      clearEnv(env);
    } finally {
      store.close();
    }
  });

  it("pending_delta_docs_count 仅计 drifted × ai_accessible_all=1（域授权投影联动）", async () => {
    const vault = createTempVault("cheeses-ai-delta-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    const fs = await import("node:fs");
    const path = await import("node:path");
    try {
      const noteRel = "notes/tagged.md";
      const notePath = path.join(vault.realDir, noteRel);
      fs.mkdirSync(path.dirname(notePath), { recursive: true });
      fs.writeFileSync(notePath, "---\ntags:\n  - 架构\n---\n\n# 笔记\n\n正文一。\n", "utf8");
      const { createApp } = await import("../../../src/app.js");
      const { services } = createApp({
        libraryRealDir: vault.realDir,
        watcherEnabled: false,
        store,
      });
      await services.system.initializeOnBoot();
      await services.domains.createDomain(
        CreateDomainRequestSchema.parse({
          name: "工程域",
          ai_accessible: true,
          match_tags: ["架构"],
        }),
        { role: "local_owner", actorId: "local-owner" },
      );
      await services.documents.runSyncedScan("manual_calibrate");
      expect(ai.getStatus().pending_delta_docs_count).toBe(0); // synced 不计

      // 改盘制造漂移 → 校准后 drifted × 授权 → 计 1
      fs.writeFileSync(
        notePath,
        "---\ntags:\n  - 架构\n---\n\n# 笔记\n\n正文二（漂移）。\n",
        "utf8",
      );
      await services.documents.runSyncedScan("manual_calibrate");
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
    } finally {
      store.close();
    }
  });
});
