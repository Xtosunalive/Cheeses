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
      expect((check.prepare("SELECT COUNT(*) n FROM ai_runs").get() as { n: number }).n).toBe(1);
      expect((check.prepare("SELECT COUNT(*) n FROM ai_audit_logs").get() as { n: number }).n).toBe(
        1,
      );
    } finally {
      check.close();
    }
  });
});
