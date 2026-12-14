import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DOMAIN_ID, normalizeTerm } from "@cheeses/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { createTempVault } from "../../../../vitest.setup.js";
import { serializeConceptMarkdown } from "../../src/core/loader-concepts.js";
import { RUNTIME_TABLES_PRESERVED_ON_REBUILD } from "../../src/core/sqlite-ai-schema.js";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v1.0 SQLite 门禁（契约 06 §5.1–§5.3，SCHEMA_VERSION = "1.0.0"）：
 * - 新列（documents.resolved_domain_ids_json / ai_batch_allowed、concepts.mcp_accessible）
 *   与 MCP 门禁联合索引 `idx_concepts_mcp_gate`、`idx_pending_origin` 存在；
 * - 新增 5 张运行态表（ai_runs / synonym_clusters / pending_relations / wiki_drafts /
 *   ai_audit_logs）建表；
 * - 重建保留边界（v2.1 §5.3）：常规真身重建仅清空真身投影，全部 pending（含 wikilink）保留至重发现原子替换；
 *   llm_discovery pending 与全部运行态表保留，且剔除已确认/已驳回过期项；
 * - 审计过期清理与统一写入/查询通道。
 */

const openVaults: string[] = [];
const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  while (openVaults.length > 0) {
    const dir = openVaults.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(prefix = "cheeses-sqlite-ai-"): { realDir: string } {
  const vault = createTempVault(prefix);
  openVaults.push(vault.realDir);
  return { realDir: vault.realDir };
}

function trackedStore(realDir: string): SqliteFtsReadModelStore {
  const store = new SqliteFtsReadModelStore(realDir);
  openStores.push(store);
  return store;
}

function openRawDb(realDir: string): Database.Database {
  return new Database(path.join(realDir, ".cheeses/index.sqlite"));
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

function seedCertifiedConceptPage(realDir: string, name: string, aliases: string[] = []): void {
  const frontmatter = {
    spec_version: "1.0" as const,
    id: `c-${normalizeTerm(name).replace(/\s+/g, "-")}`,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name,
    aliases,
    summary: `${name} 的一句话简介`,
    tags: [],
    certification: "certified" as const,
    ontology_version: 1,
    properties: {},
    evidence: [],
    lifecycle: "active" as const,
  };
  const body = `\n# ${name}\n\n## 要点\n- ${name} 要点\n\n## 说明与思考\n`;
  fs.mkdirSync(path.join(realDir, "concepts"), { recursive: true });
  fs.writeFileSync(
    path.join(realDir, `concepts/${normalizeTerm(name).replace(/\s+/g, "-")}.md`),
    serializeConceptMarkdown(frontmatter, body),
    "utf8",
  );
}

function seedDecisions(realDir: string, rejectedTerm: string): void {
  const doc = {
    spec_version: "1.0",
    decisions: [
      {
        kind: "concept",
        fingerprint: `concept:${normalizeTerm(rejectedTerm)}`,
        document_id: "doc-seed-1",
        document_hash: "sha256:seed",
        rejected_at: "2026-12-01T00:00:00.000Z",
      },
    ],
  };
  fs.mkdirSync(path.join(realDir, "ontology"), { recursive: true });
  fs.writeFileSync(
    path.join(realDir, "ontology/decisions.yaml"),
    stringifyYaml(doc, { lineWidth: 0 }),
    "utf8",
  );
}

describe("core/sqlite v1.4.0 schema & rebuild boundary (contract 06 §5.1–§5.3)", () => {
  it("creates the 1.4.0 columns, mcp_gate index, and all five AI runtime tables", () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);

    expect(SCHEMA_VERSION).toBe("3.6.0");
    const db = openRawDb(realDir);
    try {
      expect(tableColumns(db, "documents")).toContain("resolved_domain_ids_json");
      expect(tableColumns(db, "documents")).toContain("ai_batch_allowed");
      expect(tableColumns(db, "concepts")).toContain("mcp_accessible");
      expect(tableColumns(db, "documents")).not.toContain("ai_accessible_all");
      expect(tableColumns(db, "concepts")).not.toContain("ai_accessible_all");
      expect(tableColumns(db, "pending_concepts")).toEqual(
        expect.arrayContaining([
          "pending_key",
          "origin",
          "run_id",
          "name",
          "normalized_name",
          "draft_summary",
          "draft_properties_json",
          "evidence_json",
          "discovered_at",
        ]),
      );
      // ADR-095：恒空的 suggested_domain_id 落库列退役（建议域改读取时推导），全新库不再建该列
      expect(tableColumns(db, "pending_concepts")).not.toContain("suggested_domain_id");
      expect(tableColumns(db, "pending_concepts")).toContain("owner_user_id");

      const indexNames = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(indexNames).toContain("idx_concepts_mcp_gate");
      expect(indexNames).toContain("idx_pending_origin");
      expect(indexNames).toContain("idx_ai_runs_task_started");
      expect(indexNames).toContain("idx_pending_rel_source");
      expect(indexNames).toContain("idx_pending_rel_target");
      expect(indexNames).toContain("idx_ai_audit_created_at");

      const tableNames = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      // 重建保留清单里的每张运行态表（含 sync_logs）都必须物理建表
      for (const table of RUNTIME_TABLES_PRESERVED_ON_REBUILD) {
        expect(tableNames).toContain(table);
      }
      expect(store.getMeta().loadError).toBeNull();
    } finally {
      db.close();
    }
  });

  it("rebuild keeps llm_discovery pending, runtime tables AND wikilink pending (v2.1 §5.3 atomic replacement), clears only truth projections", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    // 同步流水先落一条（运行流水，重建必须保留）
    store.appendSyncLog({
      trigger: "boot",
      started_at: "2026-12-03T10:00:00.000Z",
      duration_ms: 3,
      status: "ok",
      summary: "重建边界测试种子流水",
    });

    // wikilink 候选走 store 通道（origin 缺省 wikilink）
    store.upsertPendingConcept({
      pending_key: normalizeTerm("双链候选"),
      name: "双链候选",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/a.md",
          content_hash: "sha256:a",
          locator: "L1",
          excerpt: "[[双链候选]]",
        },
      ],
    });

    // llm 提案与运行态数据走原始 SQL（M9 管线前的种子数据）
    const seed = openRawDb(realDir);
    seed
      .prepare(
        "INSERT INTO pending_concepts (pending_key, origin, run_id, name, normalized_name, evidence_json, discovered_at) VALUES ('llm-1', 'llm_discovery', 'run-1', '云端候选', ?, '[]', '2026-12-03T00:00:00.000Z')",
      )
      .run(normalizeTerm("云端候选"));
    seed
      .prepare(
        "INSERT INTO ai_runs (run_id, idempotency_key, task_type, status, started_at) VALUES ('run-1', 'idem-1', 'discovery', 'completed', '2026-12-03T00:00:00.000Z')",
      )
      .run();
    seed
      .prepare(
        "INSERT INTO synonym_clusters (cluster_id, run_id, target_mode, primary_key, member_pending_keys_json, created_at) VALUES ('cl-1', 'run-1', 'merge_pending', 'llm-1', '[\"llm-1\"]', '2026-12-03T00:00:00.000Z')",
      )
      .run();
    seed
      .prepare(
        "INSERT INTO pending_relations (pending_rel_id, run_id, source_ref_kind, source_ref, source_name, target_ref_kind, target_ref, target_name, relation_type, rationale, created_at) VALUES ('pr-1', 'run-1', 'pending', 'llm-1', '云端候选', 'pending', 'llm-1', '云端候选', 'RELATED_TO', '同候选自相关占位', '2026-12-03T00:00:00.000Z')",
      )
      .run();
    seed
      .prepare(
        "INSERT INTO wiki_drafts (draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256, suggested_mode, created_at) VALUES ('wd-1', 'concept-1', 'run-1', '草稿', 'sha256:draft', 'sha256:base', 'fill', '2026-12-03T00:00:00.000Z')",
      )
      .run();
    seed.close();

    store.appendAiAuditLog({
      category: "pii_event",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      status: "ok",
      ref_ids: ["doc-1"],
      detail_summary: "自动脱敏 1 处",
      duration_ms: 5,
    });

    await store.rebuildFromDisk();

    const check = openRawDb(realDir);
    try {
      const countByOrigin = (
        check
          .prepare("SELECT origin, COUNT(*) n FROM pending_concepts GROUP BY origin")
          .all() as Array<{ origin: string; n: number }>
      ).reduce<Record<string, number>>((acc, row) => {
        acc[row.origin] = row.n;
        return acc;
      }, {});
      // v2.1 / ADR-097（契约 06 §5.3）：重建保留 wikilink 候选（窗口内读侧持续可见），
      // 清退改由重发现完成后 setPendingConcepts 的单事务差量原子替换承担。
      expect(countByOrigin.wikilink ?? 0).toBe(1);
      expect(countByOrigin.llm_discovery ?? 0).toBe(1);

      expect((check.prepare("SELECT COUNT(*) n FROM ai_runs").get() as { n: number }).n).toBe(1);
      expect(
        (check.prepare("SELECT COUNT(*) n FROM synonym_clusters").get() as { n: number }).n,
      ).toBe(1);
      expect(
        (check.prepare("SELECT COUNT(*) n FROM pending_relations").get() as { n: number }).n,
      ).toBe(1);
      expect((check.prepare("SELECT COUNT(*) n FROM wiki_drafts").get() as { n: number }).n).toBe(
        1,
      );
      expect((check.prepare("SELECT COUNT(*) n FROM ai_audit_logs").get() as { n: number }).n).toBe(
        1,
      );
      // 运行流水（sync_logs）跨重建保留
      expect((check.prepare("SELECT COUNT(*) n FROM sync_logs").get() as { n: number }).n).toBe(1);
    } finally {
      check.close();
    }
  });

  it("prunes superseded llm_discovery pending on rebuild (confirmed names/aliases and rejected fingerprints)", async () => {
    const { realDir } = makeVault();
    seedCertifiedConceptPage(realDir, "Apache Kafka", ["卡夫卡"]);
    seedDecisions(realDir, "噪音词");
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    const seed = openRawDb(realDir);
    const insertLlm = seed.prepare(
      "INSERT INTO pending_concepts (pending_key, origin, run_id, name, normalized_name, evidence_json, discovered_at) VALUES (?, 'llm_discovery', 'run-1', ?, ?, '[]', '2026-12-03T00:00:00.000Z')",
    );
    insertLlm.run("llm-confirmed", "apache   kafka", normalizeTerm("apache   kafka"));
    insertLlm.run("llm-alias", "卡夫卡", normalizeTerm("卡夫卡"));
    insertLlm.run(
      "llm-fullwidth",
      "ＡＰＡＣＨＥ　ＫＡＦＫＡ",
      normalizeTerm("ＡＰＡＣＨＥ　ＫＡＦＫＡ"),
    );
    insertLlm.run("llm-rejected", "噪音词", normalizeTerm("噪音词"));
    insertLlm.run("llm-fresh", "死信队列", normalizeTerm("死信队列"));
    seed.close();

    await store.rebuildFromDisk();

    const check = openRawDb(realDir);
    try {
      const remaining = (
        check
          .prepare("SELECT pending_key FROM pending_concepts WHERE origin = 'llm_discovery'")
          .all() as Array<{ pending_key: string }>
      ).map((row) => row.pending_key);
      expect(remaining).toEqual(["llm-fresh"]);
    } finally {
      check.close();
    }
  });

  it("prunes expired audit logs by retention days and lists newest first", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    const db = openRawDb(realDir);
    db.prepare(
      "INSERT INTO ai_audit_logs (category, operation, actor, status, detail_summary, created_at) VALUES ('llm_call', 'discovery', 'LocalOwner', 'ok', '陈年流水', datetime('now', '-400 days'))",
    ).run();
    db.prepare(
      "INSERT INTO ai_audit_logs (category, operation, actor, status, detail_summary, created_at) VALUES ('llm_call', 'discovery', 'LocalOwner', 'ok', '较旧流水', datetime('now', '-120 days'))",
    ).run();
    db.close();

    const appended = store.appendAiAuditLog({
      category: "mcp_query",
      operation: "search_concepts",
      actor: "AIConsumer",
      provider: "mcp_http",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      status: "ok",
      ref_ids: [],
      detail_summary: "MCP 查询",
      duration_ms: 3,
    });
    expect(appended.id).toBeGreaterThan(0);

    // 显式过期清理（启动时 / 修改保留天数时）：-400 天与 -120 天两条均超 90 天保留期
    const pruned = store.pruneExpiredAuditLogs(90);
    expect(pruned).toBe(2);

    const logs = store.listRecentAuditLogs(10);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.detail_summary).toBe("MCP 查询");
    expect(logs[0]?.category).toBe("mcp_query");
    expect(logs[0]?.actor).toBe("AIConsumer");

    // 写入时按保留天数抽样触发：再塞一条过期行，带 retentionDays 的 append 即场清理
    const db2 = openRawDb(realDir);
    db2
      .prepare(
        "INSERT INTO ai_audit_logs (category, operation, actor, status, detail_summary, created_at) VALUES ('pii_event', 'discovery', 'LocalOwner', 'ok', '刚过期', datetime('now', '-91 days'))",
      )
      .run();
    db2.close();
    store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "wiki",
        actor: "LocalOwner",
        provider: "",
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status: "ok",
        ref_ids: [],
        detail_summary: "写入触发抽样清理",
        duration_ms: 4,
      },
      90,
    );
    const afterAppend = store.listRecentAuditLogs(10);
    expect(afterAppend).toHaveLength(2);
    expect(afterAppend.some((log) => log.detail_summary === "刚过期")).toBe(false);
  });

  it("auto-rebuilds a legacy v0.2.5 (schema_version=2) library file into 1.4.0 with runtime ledgers restarted", async () => {
    const { realDir } = makeVault();
    fs.mkdirSync(path.join(realDir, ".cheeses"), { recursive: true });
    const legacy = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    legacy.exec("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    legacy.prepare("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2')").run();
    legacy.exec("CREATE TABLE documents (id TEXT PRIMARY KEY)");
    legacy.prepare("INSERT INTO documents (id) VALUES ('stale-v2-doc')").run();
    legacy.close();

    const store = trackedStore(realDir);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();

    const check = openRawDb(realDir);
    try {
      expect(
        (
          check.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as {
            value: string;
          }
        ).value,
      ).toBe("3.6.0");
      expect((check.prepare("SELECT COUNT(*) n FROM documents").get() as { n: number }).n).toBe(0);
      // 升级是整文件重建（契约 §5.3 唯一允许全清的场景），5 张运行态表已重建为空
      expect((check.prepare("SELECT COUNT(*) n FROM ai_runs").get() as { n: number }).n).toBe(0);
      expect((check.prepare("SELECT COUNT(*) n FROM ai_audit_logs").get() as { n: number }).n).toBe(
        0,
      );
    } finally {
      check.close();
    }
  });

  it("projection enricher seam: registered enricher flows through setRuntimeDocument/Concept and rebuild mirror; unregistered stays on defaults", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    // 未注册：直通缺省（落库 [] / 0 / []）
    const rawDoc = {
      document: {
        id: "doc-enrich-1",
        relative_path: "notes/enrich.md",
        title: "计算态缺省文档",
        content_hash: "sha256:e1",
        acknowledged_hash: "sha256:e1",
        status: "synced" as const,
        source_root: "default",
        mount_status: "mounted" as const,
        excluded_by_blacklist: false,
        ingested_at: "2026-12-03T00:00:00.000Z",
        acknowledged_at: "2026-12-03T00:00:00.000Z",
      },
      content_markdown: "# 文档",
      wikilinks: [],
    };
    store.setRuntimeDocument(rawDoc);
    let db = openRawDb(realDir);
    let row = db
      .prepare(
        "SELECT resolved_domain_ids_json, ai_batch_allowed, source_tags_json FROM documents WHERE id = 'doc-enrich-1'",
      )
      .get() as {
      resolved_domain_ids_json: string;
      ai_batch_allowed: number;
      source_tags_json: string;
    };
    expect(JSON.parse(row.resolved_domain_ids_json)).toEqual([]);
    expect(row.ai_batch_allowed).toBe(0);
    expect(JSON.parse(row.source_tags_json)).toEqual([]);
    db.close();

    // 注册 enricher：写路径自动补齐计算态
    store.setProjectionEnricher(({ document, concept }) => {
      if (document) {
        return {
          resolved_domain_ids: [DEFAULT_DOMAIN_ID],
          ai_batch_allowed: 1,
          source_tags: ["架构", "读书笔记"],
        };
      }
      return { mcp_accessible: concept?.domain_ids.length === 1 ? 1 : 0 };
    });

    store.setRuntimeDocument(rawDoc);
    db = openRawDb(realDir);
    row = db
      .prepare(
        "SELECT resolved_domain_ids_json, ai_batch_allowed, source_tags_json FROM documents WHERE id = 'doc-enrich-1'",
      )
      .get() as {
      resolved_domain_ids_json: string;
      ai_batch_allowed: number;
      source_tags_json: string;
    };
    expect(JSON.parse(row.resolved_domain_ids_json)).toEqual([DEFAULT_DOMAIN_ID]);
    expect(row.ai_batch_allowed).toBe(1);
    expect(JSON.parse(row.source_tags_json)).toEqual(["架构", "读书笔记"]);

    // 概念写路径同样经过 enricher（此处直接构造最小 RuntimeConcept 走引擎写通道）
    const concept = {
      id: "c-enrich-1",
      domain_ids: [DEFAULT_DOMAIN_ID],
      name: "计算态概念",
      aliases: [],
      summary: "enricher 概念",
      key_points: ["要点"],
      properties: {},
      tags: [],
      evidence: [],
      certification: "certified" as const,
      format_status: "valid" as const,
      note_path: "concepts/计算态概念.md",
      lifecycle: "active" as const,
      ontology_version: 1,
    };
    store.setRuntimeConcept({
      concept,
      file_sha256: "sha256:c1",
      free_body_markdown: "",
      has_key_points_heading: true,
    });
    const conceptRow = db
      .prepare("SELECT mcp_accessible FROM concepts WHERE id = 'c-enrich-1'")
      .get() as { mcp_accessible: number };
    expect(conceptRow.mcp_accessible).toBe(1);
    db.close();

    // 重建镜像路径同样经 enricher（磁盘真身快照 → enrich → 落库）：
    // 概念页来自磁盘真身，重建后其计算态列应保留 enricher 计算值
    seedCertifiedConceptPage(realDir, "镜像概念");
    await store.rebuildFromDisk();
    db = openRawDb(realDir);
    const rebuiltConcept = db
      .prepare("SELECT mcp_accessible FROM concepts WHERE name = '镜像概念'")
      .get() as { mcp_accessible: number } | undefined;
    expect(rebuiltConcept?.mcp_accessible).toBe(1);
    db.close();

    // 注销：恢复直通缺省
    store.setProjectionEnricher(null);
    store.setRuntimeDocument(rawDoc);
    db = openRawDb(realDir);
    const rowAfterUnregister = db
      .prepare("SELECT ai_batch_allowed FROM documents WHERE id = 'doc-enrich-1'")
      .get() as { ai_batch_allowed: number };
    expect(rowAfterUnregister.ai_batch_allowed).toBe(0);
    db.close();
  });

  it("ai_runs minimal read face: listRecentAiRuns ordered by started_at DESC and getLatestAiRun", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    expect(store.getLatestAiRun()).toBeNull();

    const db = openRawDb(realDir);
    const insertRun = db.prepare(
      "INSERT INTO ai_runs (run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, filtered_hallucination_count, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insertRun.run(
      "run-old",
      "idem-1",
      "discovery",
      "completed",
      '["doc-1"]',
      '{"doc-1":"sha256:1"}',
      2,
      1,
      "2026-12-01T00:00:00.000Z",
      "2026-12-01T00:01:00.000Z",
    );
    insertRun.run(
      "run-new",
      "idem-2",
      "wiki",
      "running",
      "[]",
      "{}",
      0,
      0,
      "2026-12-03T00:00:00.000Z",
      null,
    );
    db.close();

    const runs = store.listRecentAiRuns(10);
    expect(runs.map((run) => run.run_id)).toEqual(["run-new", "run-old"]);
    expect(runs[1]?.scope_doc_ids).toEqual(["doc-1"]);
    expect(runs[1]?.doc_hashes).toEqual({ "doc-1": "sha256:1" });
    expect(runs[1]?.pii_redacted_count).toBe(2);
    expect(runs[1]?.filtered_hallucination_count).toBe(1);
    expect(runs[0]?.status).toBe("running");
    expect(runs[0]?.finished_at).toBeNull();

    const latest = store.getLatestAiRun();
    expect(latest?.run_id).toBe("run-new");
  });

  it("历史上 schema_version='1.0.0' 但缺关键列的畸形旧索引，启动安全丢弃重建零崩溃（不误走原地升版）", async () => {
    const vault = createTempVault("cheeses-legacy-100-upgrade-");
    const indexDir = path.join(vault.realDir, ".cheeses");
    fs.mkdirSync(indexDir, { recursive: true });
    const legacyDb = new Database(path.join(indexDir, "index.sqlite"));
    legacyDb.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1.0.0');
      INSERT INTO schema_meta (key, value) VALUES ('needs_rebuild', '0');
      CREATE TABLE concepts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE documents (id TEXT PRIMARY KEY, relative_path TEXT NOT NULL);
    `);
    legacyDb.close();

    const store = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(store);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();

    const db = openRawDb(vault.realDir);
    const conceptCols = (db.pragma("table_info(concepts)") as Array<{ name: string }>).map(
      (c) => c.name,
    );
    const docCols = (db.pragma("table_info(documents)") as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(conceptCols).toContain("mcp_accessible");
    expect(docCols).toContain("resolved_domain_ids_json");
    expect(docCols).toContain("ai_batch_allowed");
    expect(conceptCols).not.toContain("ai_accessible_all");
    expect(docCols).not.toContain("ai_accessible_all");
    db.close();
  });
});
