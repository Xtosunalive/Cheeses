import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

const tmpDirs: string[] = [];
const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function createVaultDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

describe("index.sqlite 2.1.0 → 3.0.0 原地前向升版与 M22 派生表（VAL-16 / 契约 06 §一）", () => {
  it("upgrades 2.1.0 in place to 3.0.0: preserves ai_runs & ai_audit_logs, adds job_id + discovery_jobs + discovery_chunk_cache", () => {
    const vault = createVaultDir("cheeses-upgrade-v30-");
    const dbPath = path.join(vault, ".cheeses/index.sqlite");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    // 先建一个现代库再降级成 2.1.0 形态（移除 discovery_jobs / discovery_chunk_cache / ai_runs.job_id）
    const init = new SqliteFtsReadModelStore(vault);
    init.insertAiRun({
      run_id: "run-legacy-210",
      idempotency_key: "k-legacy",
      task_type: "discovery",
      status: "completed",
      scope_doc_ids: ["doc-1"],
      doc_hashes: { "doc-1": "hash-1" },
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      error_message: null,
      started_at: "2026-12-08T10:00:00.000Z",
      finished_at: "2026-12-08T10:01:00.000Z",
    });
    init.appendAiAuditLog({
      category: "llm_call",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "local",
      request_model: "qwen",
      response_model: "qwen",
      input_tokens: 10,
      output_tokens: 5,
      finish_reason: "stop",
      status: "ok",
      ref_ids: ["doc-1"],
      detail_summary: "v2.1 存量审计",
      duration_ms: 42,
    });
    init.close();

    const raw = new Database(dbPath);
    raw.exec("DROP TABLE discovery_jobs");
    raw.exec("DROP TABLE discovery_chunk_cache");
    raw.exec("ALTER TABLE ai_runs DROP COLUMN job_id");
    raw.prepare("UPDATE schema_meta SET value = '2.1.0' WHERE key = 'schema_version'").run();
    raw.close();

    const upgraded = new SqliteFtsReadModelStore(vault);
    openStores.push(upgraded);

    expect(SCHEMA_VERSION).toBe("3.6.0");
    const check = new Database(dbPath, { readonly: true });
    try {
      const version = (
        check.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as {
          value: string;
        }
      ).value;
      expect(version).toBe("3.6.0");
      const runCols = (check.pragma("table_info('ai_runs')") as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(runCols).toContain("job_id");
      const tables = (
        check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(tables).toContain("discovery_jobs");
      expect(tables).toContain("discovery_chunk_cache");
      expect((check.prepare("SELECT COUNT(*) n FROM ai_runs").get() as { n: number }).n).toBe(1);
      expect((check.prepare("SELECT COUNT(*) n FROM ai_audit_logs").get() as { n: number }).n).toBe(
        1,
      );
    } finally {
      check.close();
    }
  });

  it("supports discovery_jobs lifecycle, atomic boot interrupted marking, chunk cache PK, and unresolved doc error clearing", () => {
    const vault = createVaultDir("cheeses-m22-jobs-");
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);

    const now = "2026-12-08T12:00:00.000Z";
    store.discoveryJobs.insertJob({
      job_id: "job-1",
      run_id: null,
      scope: "incremental_authorized",
      document_id: null,
      status: "running",
      phase: "extracting",
      total_docs: 4,
      committed_docs: 1,
      failed_docs: 1,
      cached_chunks: 2,
      total_chunks: 6,
      pending_concepts_added: 2,
      clusters_added: 0,
      pending_relations_added: 0,
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      incomplete_batches: 0,
      doc_errors: [
        {
          document_id: "doc-a",
          relative_path: "notes/a.md",
          reason: "模型请求超时",
          failed_at: now,
          attempts: 3,
        },
      ],
      error_message: null,
      started_at: now,
      updated_at: now,
      finished_at: null,
    });

    expect(store.discoveryJobs.getActiveJob()?.job_id).toBe("job-1");
    // 模拟重启遗留 running → 原子置 interrupted，绝不自动续跑
    expect(store.discoveryJobs.markRunningJobsInterrupted("2026-12-08T12:05:00.000Z")).toBe(1);
    expect(store.discoveryJobs.getActiveJob()).toBeNull();
    expect(store.discoveryJobs.getJob("job-1")?.status).toBe("interrupted");

    // 块缓存主键 (doc_hash, chunk_index, model_id, prompt_ver)
    store.discoveryJobs.upsertChunkCache({
      doc_hash: "h-doc-1",
      chunk_index: 0,
      model_id: "fp-model-1",
      prompt_ver: "0123456789ab",
      payload_json: JSON.stringify({ concepts: [], relations: [] }),
      created_at: now,
    });
    expect(
      store.discoveryJobs.getChunkCache({
        doc_hash: "h-doc-1",
        chunk_index: 0,
        model_id: "fp-model-1",
        prompt_ver: "0123456789ab",
      }),
    ).not.toBeNull();
    // prompt_ver 变化自动失效
    expect(
      store.discoveryJobs.getChunkCache({
        doc_hash: "h-doc-1",
        chunk_index: 0,
        model_id: "fp-model-1",
        prompt_ver: "fedcba987654",
      }),
    ).toBeNull();

    // 未解决单文档失败投影，及单篇重试成功后的清退
    const errorsBefore = store.discoveryJobs.listUnresolvedDocumentErrors(
      {},
      new Map([["doc-a", "hash-a"]]),
    );
    expect(errorsBefore.get("doc-a")?.reason).toBe("模型请求超时");

    const errorsClearedByWatermark = store.discoveryJobs.listUnresolvedDocumentErrors(
      { "doc-a": "hash-a" },
      new Map([["doc-a", "hash-a"]]),
    );
    expect(errorsClearedByWatermark.has("doc-a")).toBe(false);
  });
});
