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
      // 允许范围未配置前（Fail-Closed 全空）待扫描与已授权笔记数均为 0
      expect(ai.getStatus().pending_delta_docs_count).toBe(0);
      expect(ai.getStatus().authorized_docs_count).toBe(0);

      await services.domains.createDomain(
        CreateDomainRequestSchema.parse({
          name: "工程域",
          match_tags: ["架构"],
        }),
        { role: "local_owner", actorId: "local-owner" },
      );
      // v1.3（ADR-073）：授权面改由 access_policy.ai_processing 声明（语义域与策略正交）
      await services.accessPolicy.updateAccessPolicy(
        { ai_processing: { allowed_dir_prefixes: ["notes"] } },
        { role: "local_owner", actorId: "local-owner" },
      );
      await services.documents.runSyncedScan("manual_calibrate");
      // 刚授权且尚未跑过发现：待扫描数应诚实为 1（与 DiscoveryPipeline 增量水位对齐）
      expect(ai.getStatus().authorized_docs_count).toBe(1);
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);

      const doc = services.store.getDocumentByRelPath(noteRel)!;
      services.store.insertAiRun({
        run_id: "run-completed-1",
        idempotency_key: "k1",
        task_type: "discovery",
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

  it("本机回环发现模型下 authorized_docs_count 与 pending_delta_docs_count 免云端白名单、仍守黑名单", async () => {
    const vault = createTempVault("cheeses-ai-loopback-status-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    const fs = await import("node:fs");
    const path = await import("node:path");
    const env = makeSlotEnv({
      CHEESES_AI_DISCOVERY_BASE_URL: "http://127.0.0.1:11434/v1",
      CHEESES_AI_DISCOVERY_MODEL: "local-qwen",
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

      // 云端白名单全空：未配模型前按云端口径为 0
      expect(ai.getStatus().authorized_docs_count).toBe(0);
      expect(ai.getStatus().pending_delta_docs_count).toBe(0);

      // 配置本机回环模型后：与 incremental_authorized 口径对齐，仅计入非黑名单文档
      applyEnv(env);
      expect(ai.getStatus().authorized_docs_count).toBe(1);
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().discovery_egress).toBe("local_loopback");
    } finally {
      clearEnv(env);
      store.close();
    }
  });

  it("ADR-083 三态水位：skip_document 跳过后待扫描归 0 且记 pii_skipped_docs_count，改策略后自动回流待扫描", async () => {
    const vault = createTempVault("cheeses-ai-tristate-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const security = new LocalSecurityManager(vault.realDir);
    const ai = new AiService(store, security);
    const fs = await import("node:fs");
    const path = await import("node:path");
    const env = makeSlotEnv({
      CHEESES_AI_DISCOVERY_BASE_URL: "https://cloud.example.com/v1",
      CHEESES_AI_DISCOVERY_MODEL: "cloud-model",
    });
    try {
      fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
      fs.writeFileSync(
        path.join(vault.realDir, "notes/pii.md"),
        "# 隐私文档\n\n联系人手机号 13800138000。\n",
        "utf8",
      );
      const { createApp } = await import("../../../src/app.js");
      const { DiscoveryPipeline } = await import("../../../src/domains/ai/discovery-pipeline.js");
      const { services } = createApp({
        libraryRealDir: vault.realDir,
        watcherEnabled: false,
        store,
      });
      await services.system.initializeOnBoot();
      await services.accessPolicy.updateAccessPolicy(
        { ai_processing: { allowed_dir_prefixes: ["notes"] } },
        { role: "local_owner", actorId: "local-owner" },
      );
      security.updatePiiSettings({ enabled_for_cloud: true, mode: "skip_document" });
      applyEnv(env);

      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().pii_skipped_docs_count).toBe(0);
      expect(ai.getStatus().discovery_egress).toBe("cloud_api");

      let llmCalls = 0;
      const pipeline = new DiscoveryPipeline({
        store,
        piiGuard: ai.piiGuard,
        security,
        callLlm: async () => {
          llmCalls += 1;
          return {
            content: JSON.stringify({ concepts: [], relations: [], clusters: [] }),
            provider: "cloud.example.com",
            request_model: "cloud-model",
            response_model: "cloud-model",
            input_tokens: 1,
            output_tokens: 1,
            finish_reason: "stop",
            latency_ms: 1,
          };
        },
      });
      const firstRun = await pipeline.runDiscovery({ scope: "incremental_authorized" });
      expect(firstRun.status).toBe("skipped_pii");
      expect(firstRun.pii_skipped_count).toBe(1);
      expect(llmCalls).toBe(0);

      // 扫完后待扫描归 0，跳过篇目进入独立 pii_skipped_docs_count
      expect(ai.getStatus().pending_delta_docs_count).toBe(0);
      expect(ai.getStatus().pii_skipped_docs_count).toBe(1);

      // 策略不变再次扫描：0 重复处理
      const idleRun = await pipeline.runDiscovery({ scope: "incremental_authorized" });
      expect(idleRun.processed_docs).toBe(0);
      expect(idleRun.pii_skipped_count).toBe(0);

      // 切换隐私策略（redact_and_restore）：自动回流待扫描并可正常处理
      security.updatePiiSettings({ mode: "redact_and_restore" });
      expect(ai.getStatus().pending_delta_docs_count).toBe(1);
      expect(ai.getStatus().pii_skipped_docs_count).toBe(0);
    } finally {
      clearEnv(env);
      store.close();
    }
  });
});
