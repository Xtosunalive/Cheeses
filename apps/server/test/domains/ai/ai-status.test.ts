import { CreateDomainRequestSchema, LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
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
    CHEESES_AI_CHAT_BASE_URL: "http://127.0.0.1:9/v1",
    CHEESES_AI_CHAT_MODEL: "test-model",
    CHEESES_AI_CHAT_API_KEY_VAR: "CHEESES_TEST_CHAT_KEY",
    CHEESES_TEST_CHAT_KEY: "sk-test-do-not-use-000000000000",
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
  it("models 双槽位（chat / embedding）、last_run=null、pending_delta 计数（无 ai_preferences）", async () => {
    const vault = createTempVault("cheeses-ai-status-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    try {
      const env = makeSlotEnv();
      applyEnv(env);
      try {
        const status = ai.getStatus();
        expect(status.models.length).toBe(2);
        expect(status.models.find((m) => m.task === "chat")?.enabled).toBe(true);
        expect(status.last_run).toBeNull(); // M8 期发现管线未上线：null 是诚实态
        expect(status.pending_delta_docs_count).toBe(0);
        expect("ai_preferences" in status).toBe(false);
        // 0 明文密钥
        expect(JSON.stringify(status)).not.toContain("sk-test-do-not-use");
      } finally {
        clearEnv(env);
      }
    } finally {
      store.close();
    }
  });

  it("pending_delta_docs_count 按 (document_id, content_hash) 增量水位统计已授权待扫描笔记（ADR-058）", async () => {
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
      // 2A 纯黑名单口径：非黑名单文档默认纳入待扫描
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().authorized_docs_count).toBe(1);

      await services.domains.createDomain(
        CreateDomainRequestSchema.parse({
          name: "工程域",
          match_tags: ["架构"],
        }),
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      await services.documents.runSyncedScan("manual_calibrate");
      expect(ai.getStatus().authorized_docs_count).toBe(1);
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);

      const doc = services.store.getDocumentByRelPath(noteRel)!;
      services.store.insertAiRun({
        run_id: "run-completed-1",
        idempotency_key: "k1",
        task_type: "chat",
        status: "completed",
        scope_doc_ids: [doc.document.id],
        doc_hashes: { [doc.document.id]: doc.document.content_hash },
        pii_redacted_count: 0,
        pii_skipped_count: 0,
        filtered_hallucination_count: 0,
        error_message: null,
        started_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
      });
      // 完成扫描并记水位后待扫描归 0
      expect(ai.getStatus().pending_delta_docs_count).toBe(0);

      // 改盘变更内容哈希 → 待扫描数重新回到 1
      fs.writeFileSync(
        notePath,
        "---\ntags:\n  - 架构\n---\n\n# 笔记\n\n正文二（已改动）。\n",
        "utf8",
      );
      await services.documents.runSyncedScan("manual_calibrate");
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
    } finally {
      store.close();
    }
  });

  it("2A 纯黑名单下无论未配或本机回环模型均仅计入非黑名单文档，且返回 chat_egress", async () => {
    const vault = createTempVault("cheeses-ai-loopback-status-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    const fs = await import("node:fs");
    const path = await import("node:path");
    const env = makeSlotEnv({
      CHEESES_AI_CHAT_BASE_URL: "http://127.0.0.1:11434/v1",
      CHEESES_AI_CHAT_MODEL: "local-qwen",
    });
    try {
      fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
      fs.mkdirSync(path.join(vault.realDir, "blocked"), { recursive: true });
      fs.writeFileSync(path.join(vault.realDir, "notes/free.md"), "# 自由笔记\n\n内容。\n", "utf8");
      fs.writeFileSync(
        path.join(vault.realDir, "blocked/secret.md"),
        "# 黑名单\n\n禁扫。\n",
        "utf8",
      );
      const { createApp } = await import("../../../src/app.js");
      const { services } = createApp({
        libraryRealDir: vault.realDir,
        watcherEnabled: false,
        store,
      });
      await services.system.initializeOnBoot();
      await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "blocked" });

      // 2A 纯黑名单：仅计入非黑名单文档
      expect(ai.getStatus().authorized_docs_count).toBe(1);
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().chat_egress).toBeUndefined();

      applyEnv(env);
      expect(ai.getStatus().authorized_docs_count).toBe(1);
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().chat_egress).toBe("local_loopback");
    } finally {
      clearEnv(env);
      store.close();
    }
  });
});
