import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * SQLite 1.0.0 → 1.3.0 原地升版保活镜像单测（v1.3.md §3.1 L2 迁移保活 / AC-R13-02 / EC-16）：
 * 旧版 1.0.0 索引（含 `ai_accessible_all` 旧列与运行态数据）打开时原地升版——
 * - `documents.ai_batch_allowed` / `concepts.mcp_accessible` 增列 + `idx_concepts_mcp_gate`
 *   重建 + 旧列 DROP（零兼容层，全链消灭旧列名）；
 * - 运行态表 `sync_logs / ai_runs / pending_concepts(llm_discovery) / synonym_clusters /
 *   pending_relations / wiki_drafts / ai_audit_logs` 100% 存活；
 * - `documents.pii_tagged / pii_hit_summary` 标记 100% 存活（升版后重建投影不丢）。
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

/** 手工搭建一个带完整运行态数据与 PII 标记的 v1.0.0 索引（模拟真实旧库形态）。 */
function seedLegacyV100Index(vaultRealDir: string): void {
  const indexDir = path.join(vaultRealDir, ".cheeses");
  fs.mkdirSync(indexDir, { recursive: true });
  const db = new Database(path.join(indexDir, "index.sqlite"));
  db.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1.0.0');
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
      ai_accessible_all INTEGER NOT NULL DEFAULT 1,
      pii_tagged INTEGER NOT NULL DEFAULT 1,
      pii_hit_summary TEXT NOT NULL DEFAULT '自动脱敏 2 处',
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
      ai_accessible_all INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX idx_concepts_mcp_gate ON concepts(lifecycle, certification, format_status, ai_accessible_all);
    INSERT INTO documents (id, relative_path) VALUES ('doc-legacy-1', 'notes/legacy.md');
    INSERT INTO concepts (id, name) VALUES ('c-legacy-1', '旧库概念');
    CREATE TABLE concept_domains (concept_id TEXT NOT NULL, domain_id TEXT NOT NULL, PRIMARY KEY (concept_id, domain_id));
    CREATE TABLE concept_properties (concept_id TEXT NOT NULL, prop_key TEXT NOT NULL, prop_value TEXT NOT NULL, PRIMARY KEY (concept_id, prop_key));
    CREATE TABLE concept_evidence (id INTEGER PRIMARY KEY AUTOINCREMENT, concept_id TEXT NOT NULL, document_id TEXT NOT NULL, source_root TEXT NOT NULL DEFAULT 'default', relative_path TEXT NOT NULL DEFAULT '', dir_path TEXT NOT NULL DEFAULT '', locator TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', content_hash TEXT NOT NULL DEFAULT '');
    CREATE TABLE relations (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, target_id TEXT NOT NULL, relation_type TEXT NOT NULL, rationale TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', lifecycle TEXT NOT NULL DEFAULT 'active', ontology_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE pending_concepts (pending_key TEXT PRIMARY KEY, origin TEXT NOT NULL DEFAULT 'wikilink', run_id TEXT, name TEXT NOT NULL, normalized_name TEXT NOT NULL DEFAULT '', draft_summary TEXT NOT NULL DEFAULT '', draft_properties_json TEXT NOT NULL DEFAULT '{}', suggested_domain_id TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', discovered_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE INDEX idx_pending_origin ON pending_concepts(origin);
    CREATE TABLE sync_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, trigger TEXT NOT NULL, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, summary TEXT NOT NULL);
    CREATE VIRTUAL TABLE fts_concepts USING fts5(concept_id UNINDEXED, name, aliases_text, summary, key_points_text, tags_text, properties_text);
    CREATE VIRTUAL TABLE fts_documents USING fts5(document_id UNINDEXED, source_root UNINDEXED, relative_path, title, body_text);
  `);
  // 运行态数据（升版后必须 100% 存活）
  db.prepare(
    "INSERT INTO sync_logs (trigger, started_at, duration_ms, status, summary) VALUES ('boot', '2026-01-01T00:00:00Z', 10, 'ok', '旧库同步流水')",
  ).run();
  db.prepare(
    "INSERT INTO pending_concepts (pending_key, origin, run_id, name, evidence_json) VALUES ('pk-llm', 'llm_discovery', 'run-legacy', '旧库LLM候选', '[]')",
  ).run();
  const runtimeDdl = `
    CREATE TABLE ai_runs (run_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL DEFAULT '', task_type TEXT NOT NULL DEFAULT 'discovery', status TEXT NOT NULL DEFAULT 'completed', scope_doc_ids_json TEXT NOT NULL DEFAULT '[]', doc_hashes_json TEXT NOT NULL DEFAULT '{}', pii_redacted_count INTEGER NOT NULL DEFAULT 0, pii_skipped_count INTEGER NOT NULL DEFAULT 0, filtered_hallucination_count INTEGER NOT NULL DEFAULT 0, error_message TEXT, started_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z', finished_at TEXT);
    CREATE TABLE synonym_clusters (cluster_id TEXT PRIMARY KEY, run_id TEXT NOT NULL DEFAULT '', target_mode TEXT NOT NULL DEFAULT 'merge_pending', primary_key TEXT NOT NULL DEFAULT '', member_pending_keys_json TEXT NOT NULL DEFAULT '[]', rationale TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE pending_relations (pending_rel_id TEXT PRIMARY KEY, run_id TEXT NOT NULL DEFAULT '', source_ref_kind TEXT NOT NULL DEFAULT 'concept', source_ref TEXT NOT NULL DEFAULT '', source_name TEXT NOT NULL DEFAULT '', target_ref_kind TEXT NOT NULL DEFAULT 'concept', target_ref TEXT NOT NULL DEFAULT '', target_name TEXT NOT NULL DEFAULT '', relation_type TEXT NOT NULL DEFAULT 'BROADER', rationale TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE wiki_drafts (draft_id TEXT PRIMARY KEY, concept_id TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL DEFAULT '', draft_markdown TEXT NOT NULL DEFAULT '', draft_sha256 TEXT NOT NULL DEFAULT '', base_file_sha256 TEXT NOT NULL DEFAULT '', suggested_mode TEXT NOT NULL DEFAULT 'fill', created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
    CREATE TABLE ai_audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, operation TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'LocalOwner', provider TEXT NOT NULL DEFAULT '', request_model TEXT NOT NULL DEFAULT '', response_model TEXT NOT NULL DEFAULT '', input_tokens INTEGER, output_tokens INTEGER, finish_reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, ref_ids_json TEXT NOT NULL DEFAULT '[]', detail_summary TEXT NOT NULL DEFAULT '', duration_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z');
  `;
  db.exec(runtimeDdl);
  db.prepare(
    "INSERT INTO ai_runs (run_id, task_type, status, started_at) VALUES ('run-legacy', 'discovery', 'completed', '2026-01-01T00:00:00Z')",
  ).run();
  db.prepare(
    "INSERT INTO synonym_clusters (cluster_id, run_id, primary_key, member_pending_keys_json) VALUES ('cl-1', 'run-legacy', 'pk-llm', '[]')",
  ).run();
  db.prepare(
    "INSERT INTO pending_relations (pending_rel_id, run_id, source_ref, target_ref) VALUES ('pr-1', 'run-legacy', 'c-legacy-1', 'pk-llm')",
  ).run();
  db.prepare(
    "INSERT INTO wiki_drafts (draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256) VALUES ('wd-1', 'c-legacy-1', 'run-legacy', '旧草稿', 'sha256:d', 'sha256:b')",
  ).run();
  db.prepare(
    "INSERT INTO ai_audit_logs (category, operation, status, detail_summary) VALUES ('llm_call', 'discovery', 'ok', '旧库审计流水')",
  ).run();
  db.close();
}

function openRawDb(vaultRealDir: string): Database.Database {
  return new Database(path.join(vaultRealDir, ".cheeses", "index.sqlite"), { readonly: true });
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info("${table}")`) as Array<{ name: string }>).map((c) => c.name);
}

describe("SQLite 1.0.0 → 1.4.0 原地升版（运行态表与 pii_tagged 100% 存活）", () => {
  it("opens the legacy index in place: gate columns swapped, old columns dropped, runtime ledgers preserved", async () => {
    expect(SCHEMA_VERSION).toBe("2.0.0");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-sqlite-upgrade-"));
    tmpDirs.push(dir);
    const { realDir } = { realDir: fs.realpathSync(dir) };
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(realDir, "notes/legacy.md"), "# 旧笔记\n\n正文一行。\n");
    // 真身侧登记该文档（重建投影从 sources.yaml 重扫；pii 标记经升版保留边界回填）
    fs.mkdirSync(path.join(realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(realDir, "ontology/sources.yaml"),
      [
        'spec_version: "1.0"',
        "documents:",
        '  - id: "doc-legacy-1"',
        '    relative_path: "notes/legacy.md"',
        '    title: "旧笔记"',
        '    acknowledged_hash: "sha256:legacy-ack"',
        '    ingested_at: "2026-01-01T00:00:00Z"',
        '    acknowledged_at: "2026-01-01T00:00:00Z"',
        "",
      ].join("\n"),
      "utf8",
    );
    seedLegacyV100Index(realDir);

    const store = new SqliteFtsReadModelStore(realDir);
    openStores.push(store);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();

    const db = openRawDb(realDir);
    try {
      // schema_version 已升 1.4.0
      const versionRow = db
        .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(versionRow.value).toBe("2.0.0");

      // 门禁列收口：新列在、旧列死（零兼容层）
      const docCols = tableColumns(db, "documents");
      const conceptCols = tableColumns(db, "concepts");
      expect(docCols).toContain("ai_batch_allowed");
      expect(conceptCols).toContain("mcp_accessible");
      expect(docCols).not.toContain("ai_accessible_all");
      expect(conceptCols).not.toContain("ai_accessible_all");

      // idx_concepts_mcp_gate 重建为 mcp_accessible 形态
      const indexRow = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_concepts_mcp_gate'",
        )
        .get() as { sql: string } | undefined;
      expect(indexRow?.sql ?? "").toContain("mcp_accessible");
      expect(indexRow?.sql ?? "").not.toContain("ai_accessible_all");

      // 运行态表 100% 存活
      const countOf = (table: string, where = ""): number =>
        (db.prepare(`SELECT COUNT(*) n FROM ${table} ${where}`).get() as { n: number }).n;
      expect(countOf("sync_logs")).toBe(1);
      expect(
        (db.prepare("SELECT summary FROM sync_logs").get() as { summary: string }).summary,
      ).toBe("旧库同步流水");
      expect(countOf("ai_runs")).toBe(1);
      expect(countOf("pending_concepts", "WHERE origin = 'llm_discovery'")).toBe(1);
      expect(countOf("synonym_clusters")).toBe(1);
      expect(countOf("pending_relations")).toBe(1);
      expect(countOf("wiki_drafts")).toBe(1);
      expect(countOf("ai_audit_logs")).toBe(1);
    } finally {
      db.close();
    }

    // 重建投影后 pii_tagged / pii_hit_summary 100% 保留（读通道如实呈现）
    const doc = store.getDocumentById("doc-legacy-1");
    expect(doc?.pii_tagged).toBe(true);
    expect(doc?.pii_hit_summary).toBe("自动脱敏 2 处");
    const dbAfter = openRawDb(realDir);
    try {
      const piiRow = dbAfter
        .prepare("SELECT pii_tagged, pii_hit_summary FROM documents WHERE id = 'doc-legacy-1'")
        .get() as { pii_tagged: number; pii_hit_summary: string };
      expect(piiRow.pii_tagged).toBe(1);
      expect(piiRow.pii_hit_summary).toBe("自动脱敏 2 处");
      // 门禁列重算后归 Fail-Closed 基线（升版不继承旧域授权；白名单全空）
      const gateRow = dbAfter
        .prepare("SELECT ai_batch_allowed FROM documents WHERE id = 'doc-legacy-1'")
        .get() as { ai_batch_allowed: number };
      expect(gateRow.ai_batch_allowed).toBe(0);
    } finally {
      dbAfter.close();
    }
  });
});
