import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * SQLite 1.3.0 → 1.4.0 原地无损升版单测（v1.4.md / ADR-085）：
 * - 旧版 1.3.0 索引（无 `draft_key_points_json` 列）原地升版到 1.4.0，补齐
 *   `pending_concepts.draft_key_points_json TEXT NOT NULL DEFAULT '[]'`；
 * - 全部运行态表（`sync_logs / ai_runs / pending_concepts / synonym_clusters /
 *   pending_relations / wiki_drafts / ai_audit_logs`）与 `documents.pii_tagged` 100% 存活；
 * - `draft_key_points` 与 `origin = 'manual_selection'` 完整读写回读，重扫双链
 *   （`setPendingConcepts`）仅清 `wikilink`，保留 `llm_discovery` 与 `manual_selection`。
 * 全部夹具跑 `os.tmpdir()`。
 */

const openStores: SqliteFtsReadModelStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function seedLegacyV130Index(vaultRealDir: string): void {
  const indexDir = path.join(vaultRealDir, ".cheeses");
  fs.mkdirSync(indexDir, { recursive: true });
  const db = new Database(path.join(indexDir, "index.sqlite"));
  db.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1.3.0');
    INSERT INTO schema_meta (key, value) VALUES ('needs_rebuild', '0');
    CREATE TABLE documents (
      id TEXT PRIMARY KEY,
      source_root TEXT NOT NULL DEFAULT 'default',
      relative_path TEXT NOT NULL,
      dir_path TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      content_hash TEXT,
      acknowledged_hash TEXT NOT NULL DEFAULT '',
      sync_status TEXT NOT NULL DEFAULT 'synced',
      mount_status TEXT NOT NULL DEFAULT 'mounted',
      excluded_by_blacklist INTEGER NOT NULL DEFAULT 0,
      source_tags_json TEXT NOT NULL DEFAULT '[]',
      wikilinks_json TEXT NOT NULL DEFAULT '[]',
      resolved_domain_ids_json TEXT NOT NULL DEFAULT '[]',
      ai_batch_allowed INTEGER NOT NULL DEFAULT 1,
      pii_tagged INTEGER NOT NULL DEFAULT 1,
      pii_hit_summary TEXT NOT NULL DEFAULT 'email×1',
      last_scanned_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z'
    );
    CREATE TABLE concepts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      key_points_json TEXT NOT NULL DEFAULT '[]',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      domain_ids_json TEXT NOT NULL DEFAULT '[]',
      properties_json TEXT NOT NULL DEFAULT '{}',
      certification TEXT NOT NULL DEFAULT 'certified',
      lifecycle TEXT NOT NULL DEFAULT 'active',
      format_status TEXT NOT NULL DEFAULT 'valid',
      note_path TEXT NOT NULL DEFAULT '',
      file_sha256 TEXT NOT NULL DEFAULT '',
      ontology_version INTEGER NOT NULL DEFAULT 1,
      free_body_readonly TEXT NOT NULL DEFAULT '',
      mcp_accessible INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_concepts_mcp_gate ON concepts(lifecycle, certification, format_status, mcp_accessible);
    INSERT INTO documents (id, relative_path) VALUES ('doc-v13-1', 'notes/v13.md');
    INSERT INTO concepts (id, name) VALUES ('c-v13-1', '既有概念');
    CREATE TABLE concept_domains (concept_id TEXT NOT NULL, domain_id TEXT NOT NULL, PRIMARY KEY (concept_id, domain_id));
    CREATE TABLE concept_properties (concept_id TEXT NOT NULL, prop_key TEXT NOT NULL, prop_value TEXT NOT NULL, PRIMARY KEY (concept_id, prop_key));
    CREATE TABLE concept_evidence (id INTEGER PRIMARY KEY AUTOINCREMENT, concept_id TEXT NOT NULL, document_id TEXT NOT NULL, source_root TEXT NOT NULL DEFAULT 'default', relative_path TEXT NOT NULL DEFAULT '', dir_path TEXT NOT NULL DEFAULT '', locator TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', content_hash TEXT NOT NULL DEFAULT '');
    CREATE TABLE relations (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, target_id TEXT NOT NULL, relation_type TEXT NOT NULL, rationale TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', lifecycle TEXT NOT NULL DEFAULT 'active', ontology_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE pending_concepts (
      pending_key TEXT PRIMARY KEY,
      origin TEXT NOT NULL DEFAULT 'wikilink',
      run_id TEXT,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL DEFAULT '',
      draft_summary TEXT NOT NULL DEFAULT '',
      draft_properties_json TEXT NOT NULL DEFAULT '{}',
      suggested_domain_id TEXT NOT NULL DEFAULT '',
      evidence_json TEXT NOT NULL DEFAULT '[]',
      discovered_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z'
    );
    CREATE INDEX idx_pending_origin ON pending_concepts(origin);
    CREATE TABLE sync_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, trigger TEXT NOT NULL, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, summary TEXT NOT NULL);
    CREATE VIRTUAL TABLE fts_concepts USING fts5(concept_id UNINDEXED, name, aliases_text, summary, key_points_text, tags_text, properties_text);
    CREATE VIRTUAL TABLE fts_documents USING fts5(document_id UNINDEXED, source_root UNINDEXED, relative_path, title, body_text);
    CREATE TABLE ai_runs (run_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL DEFAULT '', task_type TEXT NOT NULL DEFAULT 'discovery', status TEXT NOT NULL DEFAULT 'completed', scope_doc_ids_json TEXT NOT NULL DEFAULT '[]', doc_hashes_json TEXT NOT NULL DEFAULT '{}', pii_redacted_count INTEGER NOT NULL DEFAULT 0, pii_skipped_count INTEGER NOT NULL DEFAULT 0, filtered_hallucination_count INTEGER NOT NULL DEFAULT 0, error_message TEXT, started_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z', finished_at TEXT);
    CREATE TABLE synonym_clusters (cluster_id TEXT PRIMARY KEY, run_id TEXT NOT NULL DEFAULT '', target_mode TEXT NOT NULL DEFAULT 'merge_pending', primary_key TEXT NOT NULL DEFAULT '', member_pending_keys_json TEXT NOT NULL DEFAULT '[]', rationale TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE pending_relations (pending_rel_id TEXT PRIMARY KEY, run_id TEXT NOT NULL DEFAULT '', source_ref_kind TEXT NOT NULL DEFAULT 'concept', source_ref TEXT NOT NULL DEFAULT '', source_name TEXT NOT NULL DEFAULT '', target_ref_kind TEXT NOT NULL DEFAULT 'concept', target_ref TEXT NOT NULL DEFAULT '', target_name TEXT NOT NULL DEFAULT '', relation_type TEXT NOT NULL DEFAULT 'BROADER', rationale TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE wiki_drafts (draft_id TEXT PRIMARY KEY, concept_id TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL DEFAULT '', draft_markdown TEXT NOT NULL DEFAULT '', draft_sha256 TEXT NOT NULL DEFAULT '', base_file_sha256 TEXT NOT NULL DEFAULT '', suggested_mode TEXT NOT NULL DEFAULT 'fill', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE ai_audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, operation TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'LocalOwner', provider TEXT NOT NULL DEFAULT '', request_model TEXT NOT NULL DEFAULT '', response_model TEXT NOT NULL DEFAULT '', input_tokens INTEGER, output_tokens INTEGER, finish_reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, ref_ids_json TEXT NOT NULL DEFAULT '[]', detail_summary TEXT NOT NULL DEFAULT '', duration_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
  `);

  db.prepare(
    "INSERT INTO sync_logs (trigger, started_at, duration_ms, status, summary) VALUES ('boot', '2026-01-02T00:00:00Z', 12, 'ok', 'v1.3 同步流水')",
  ).run();
  const legacyEvidence = JSON.stringify([
    {
      document_id: "doc-v13-1",
      relative_path: "notes/v13.md",
      content_hash: "sha256:v13-ack",
      locator: "L3",
      excerpt: "正文含 [[双链词]]。",
    },
  ]);
  db.prepare(
    "INSERT INTO pending_concepts (pending_key, origin, run_id, name, normalized_name, draft_summary, evidence_json) VALUES ('pk-v13-llm', 'llm_discovery', 'run-v13', '旧版候选', '旧版候选', '旧版简介', ?)",
  ).run(legacyEvidence);
  db.prepare(
    "INSERT INTO ai_runs (run_id, task_type, status, started_at) VALUES ('run-v13', 'discovery', 'completed', '2026-01-02T00:00:00Z')",
  ).run();
  db.prepare(
    "INSERT INTO synonym_clusters (cluster_id, run_id, primary_key, member_pending_keys_json) VALUES ('cl-v13', 'run-v13', 'pk-v13-llm', '[]')",
  ).run();
  db.prepare(
    "INSERT INTO pending_relations (pending_rel_id, run_id, source_ref, target_ref) VALUES ('pr-v13', 'run-v13', 'c-v13-1', 'pk-v13-llm')",
  ).run();
  db.prepare(
    "INSERT INTO wiki_drafts (draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256) VALUES ('wd-v13', 'c-v13-1', 'run-v13', 'v1.3 草稿', 'sha256:d13', 'sha256:b13')",
  ).run();
  db.prepare(
    "INSERT INTO ai_audit_logs (category, operation, status, detail_summary) VALUES ('llm_call', 'discovery', 'ok', 'v1.3 审计流水')",
  ).run();
  db.close();
}

function openRawDb(vaultRealDir: string): Database.Database {
  return new Database(path.join(vaultRealDir, ".cheeses", "index.sqlite"), { readonly: true });
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info("${table}")`) as Array<{ name: string }>).map((c) => c.name);
}

describe("SQLite 1.3.0 → 1.4.0 原地无损升版（ADR-085）", () => {
  it("upgrades 1.3.0 in place: adds draft_key_points_json, preserves all runtime tables & pii_tagged, and preserves manual_selection on rescan", async () => {
    expect(SCHEMA_VERSION).toBe("3.0.0");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-sqlite-upgrade-v14-"));
    tmpDirs.push(dir);
    const realDir = fs.realpathSync(dir);
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(realDir, "notes/v13.md"), "# v1.3 笔记\n\n正文含 [[双链词]]。\n");
    fs.mkdirSync(path.join(realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(realDir, "ontology/sources.yaml"),
      [
        'spec_version: "1.0"',
        "documents:",
        '  - id: "doc-v13-1"',
        '    relative_path: "notes/v13.md"',
        '    title: "v1.3 笔记"',
        '    acknowledged_hash: "sha256:v13-ack"',
        '    ingested_at: "2026-01-01T00:00:00Z"',
        '    acknowledged_at: "2026-01-01T00:00:00Z"',
        "",
      ].join("\n"),
      "utf8",
    );
    seedLegacyV130Index(realDir);

    const store = new SqliteFtsReadModelStore(realDir);
    openStores.push(store);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();

    const db = openRawDb(realDir);
    try {
      const versionRow = db
        .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(versionRow.value).toBe("3.0.0");

      const pendingCols = tableColumns(db, "pending_concepts");
      expect(pendingCols).toContain("draft_key_points_json");
      // ADR-095：suggested_domain_id 列已退役，旧库原地升版保留残留列（NOT NULL DEFAULT ''）无害
      expect(pendingCols).toContain("suggested_domain_id");

      // 全部运行态表 100% 存活
      expect((db.prepare("SELECT COUNT(*) n FROM sync_logs").get() as { n: number }).n).toBe(1);
      expect((db.prepare("SELECT COUNT(*) n FROM ai_runs").get() as { n: number }).n).toBe(1);
      expect((db.prepare("SELECT COUNT(*) n FROM synonym_clusters").get() as { n: number }).n).toBe(
        1,
      );
      expect(
        (db.prepare("SELECT COUNT(*) n FROM pending_relations").get() as { n: number }).n,
      ).toBe(1);
      expect((db.prepare("SELECT COUNT(*) n FROM wiki_drafts").get() as { n: number }).n).toBe(1);
      expect((db.prepare("SELECT COUNT(*) n FROM ai_audit_logs").get() as { n: number }).n).toBe(1);

      // documents.pii_tagged 存活
      const piiRow = db
        .prepare("SELECT pii_tagged, pii_hit_summary FROM documents WHERE id = 'doc-v13-1'")
        .get() as { pii_tagged: number; pii_hit_summary: string };
      expect(piiRow.pii_tagged).toBe(1);
      expect(piiRow.pii_hit_summary).toBe("email×1");
    } finally {
      db.close();
    }

    // 既有的 1.3.0 llm_discovery 候选仍可回读且 draft_key_points 默认空数组
    const legacyPending = store.getPendingConcept("pk-v13-llm");
    expect(legacyPending?.draft_summary).toBe("旧版简介");
    expect(legacyPending?.draft_key_points).toEqual([]);

    // 写入带 draft_key_points 的 llm_discovery 与 manual_selection 候选并验证重扫保活
    store.upsertPendingConcept({
      pending_key: "死信队列",
      origin: "llm_discovery",
      run_id: "run-v14",
      name: "死信队列",
      certification: "pending",
      draft_summary: "隔离消费失败消息的缓冲队列。",
      draft_key_points: ["自动隔离超过重试阈值的消息", "支持人工审计与定点重放"],
      draft_properties: { 类别: "消息中间件" },
      evidence: [
        {
          document_id: "doc-v13-1",
          relative_path: "notes/v13.md",
          content_hash: "sha256:v13-ack",
          locator: "L3",
          excerpt: "正文含 [[双链词]]。",
        },
      ],
    });
    store.upsertPendingConcept({
      pending_key: "手动暂存词",
      origin: "manual_selection",
      run_id: "",
      name: "手动暂存词",
      certification: "pending",
      draft_summary: "",
      draft_key_points: [],
      draft_properties: {},
      evidence: [
        {
          document_id: "doc-v13-1",
          relative_path: "notes/v13.md",
          content_hash: "sha256:v13-ack",
          locator: "L3",
          excerpt: "正文含 [[双链词]]。",
        },
      ],
    });

    // 重扫双链仅替 wikilink，绝不清空 llm_discovery 与 manual_selection；
    // 即使新扫出的 wikilink 与既有 manual_selection / llm_discovery 同名，也绝不抛 UNIQUE 约束冲突且保留富行
    store.setPendingConcepts([
      {
        pending_key: "双链词",
        origin: "wikilink",
        name: "双链词",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-v13-1",
            relative_path: "notes/v13.md",
            content_hash: "sha256:v13-ack",
            locator: "L3",
            excerpt: "正文含 [[双链词]]。",
          },
        ],
      },
      {
        pending_key: "手动暂存词",
        origin: "wikilink",
        name: "手动暂存词",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-v13-1",
            relative_path: "notes/v13.md",
            content_hash: "sha256:v13-ack",
            locator: "L3",
            excerpt: "正文含 [[双链词]]。",
          },
        ],
      },
    ]);

    const rows = store.listAllPendingRows();
    const llmRow = rows.find((r) => r.pending_key === "死信队列");
    const manualRow = rows.find((r) => r.pending_key === "手动暂存词");
    expect(llmRow?.draft_key_points).toEqual([
      "自动隔离超过重试阈值的消息",
      "支持人工审计与定点重放",
    ]);
    expect(manualRow?.origin).toBe("manual_selection");

    // 残留的 suggested_domain_id 列对升版后的新写入行取默认空值，回读不受影响（零兼容层）
    const residualDb = openRawDb(realDir);
    try {
      const residual = residualDb
        .prepare("SELECT suggested_domain_id FROM pending_concepts WHERE pending_key = ?")
        .get("死信队列") as { suggested_domain_id: string };
      expect(residual.suggested_domain_id).toBe("");
    } finally {
      residualDb.close();
    }
    expect(llmRow).not.toHaveProperty("suggested_domain_id");
  });
});
