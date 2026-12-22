import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { COLLAB_EVIDENCE_DDL_STATEMENTS } from "../../src/core/collab-evidence-schema.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import {
  COLLAB_DDL_STATEMENTS,
  COLLAB_MIGRATIONS,
  COLLAB_SCHEMA_VERSION,
} from "../../src/core/collab-sqlite-schema.js";

/**
 * v3.7 W1（collab.sqlite 2.2.0 → 2.3.0）历史证据八表前向迁移与约束回归
 * （ADR-118–120 / 契约 06 §一.3「历史证据」，DDL 真身 `collab-evidence-schema.ts`）：
 * - 新库直建八表并登记 2.3.0 迁移账，既有权威表与令牌不受影响；
 * - 含数据的 2.2.0 合成库原地无损升级，旧行 100% 存活，新表为空；
 * - 建表与迁移在 openRaw 单事务内执行，失败整体回滚并关库，修复后重试成功；
 * - 快照脱敏剔除 auth_sessions 且八表数据随整库快照保留；
 * - CHECK / UNIQUE / 复合外键硬拦非法状态、跨库混组、伪造或不匹配库序号的引用。
 * 全部夹具跑 `os.tmpdir()`；W2 起的采集与恢复链另行验收。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];
const EVIDENCE_TABLES = [
  "source_versions",
  "evidence_records",
  "evidence_groups",
  "evidence_group_members",
  "evidence_events",
  "evidence_watermarks",
  "source_sequence_counters",
  "evidence_history_starts",
] as const;

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function openEngine(vaultRealDir: string): CollabSqliteEngine {
  const engine = CollabSqliteEngine.open(vaultRealDir);
  engines.push(engine);
  return engine;
}

function collabPath(vaultRealDir: string): string {
  return path.join(vaultRealDir, ".cheeses", "collab.sqlite");
}

/** 旧库夹具建库前先创建父目录（`.cheeses/` 不随 createTempVault 生成）。 */
function openRawLegacyDb(vaultRealDir: string): Database.Database {
  fs.mkdirSync(path.dirname(collabPath(vaultRealDir)), { recursive: true });
  return new Database(collabPath(vaultRealDir));
}

function listTables(db: Database.Database): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

function migrationVersions(db: Database.Database): string[] {
  return (
    db.prepare("SELECT version FROM collab_schema_migrations ORDER BY version").all() as Array<{
      version: string;
    }>
  ).map((row) => row.version);
}

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
}

/**
 * 合成 2.2.0 含数据库：mcp_tokens 为 2.2.0 形态（含 last_used_at / expires_at），
 * 迁移账登记 2.2.0，权威表各带一行真实形态数据。
 */
function makeLegacy220Vault(prefix: string): string {
  const vault = createTempVault(prefix);
  tmpDirs.push(vault.dir);
  const db = openRawLegacyDb(vault.realDir);
  try {
    db.exec(`
      CREATE TABLE collab_schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE org_users (
        user_id TEXT PRIMARY KEY, external_ref TEXT UNIQUE,
        employee_code TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]', department_id TEXT,
        role_title TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
        source TEXT NOT NULL DEFAULT 'local', updated_at TEXT NOT NULL
      );
      CREATE TABLE accounts (
        account_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES org_users(user_id),
        username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL DEFAULT '',
        oidc_subject TEXT UNIQUE, system_role TEXT NOT NULL DEFAULT 'contributor',
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
      );
      CREATE TABLE auth_sessions (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(account_id),
        expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL
      );
      CREATE TABLE concept_revisions (
        rev_id INTEGER PRIMARY KEY AUTOINCREMENT,
        concept_id TEXT NOT NULL, file_sha256 TEXT NOT NULL,
        snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE hash_audit_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL, actor_user_id TEXT NOT NULL, actor_role TEXT NOT NULL,
        action_id TEXT NOT NULL, risk_tier TEXT NOT NULL, target_ref TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL, detail_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE TABLE activity_events (
        event_id TEXT PRIMARY KEY, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL, event_type TEXT NOT NULL, summary TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE mcp_tokens (
        token_id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL, scoped_domain_ids_json TEXT NOT NULL DEFAULT '[]',
        created_by_user_id TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL,
        last_used_at TEXT, expires_at TEXT
      );
      INSERT INTO collab_schema_migrations (version, applied_at)
        VALUES ('2.2.0', '2026-06-01T00:00:00.000Z');
      INSERT INTO org_users (user_id, name, updated_at) VALUES ('user-1', '本机所有者', '2026-06-01T00:00:00.000Z');
      INSERT INTO accounts (account_id, user_id, username, created_at)
        VALUES ('acc-1', 'user-1', 'owner', '2026-06-01T00:00:00.000Z');
      INSERT INTO auth_sessions (session_id, account_id, expires_at, created_at)
        VALUES ('sess-1', 'acc-1', 9999999999999, 1000);
      INSERT INTO concept_revisions (concept_id, file_sha256, snapshot_json, created_at)
        VALUES ('c-1', 'sha256:rev', '{"name":"排练厅出票"}', '2026-06-01T00:00:00.000Z');
      INSERT INTO hash_audit_entries (prev_hash, entry_hash, actor_user_id, actor_role, action_id, risk_tier, outcome, created_at)
        VALUES ('genesis', 'h1', 'user-1', 'owner', 'concept.create', 'A', 'ok', '2026-06-01T00:00:00.000Z');
      INSERT INTO activity_events (event_id, target_kind, target_id, actor_user_id, event_type, summary, created_at)
        VALUES ('ae-1', 'concept', 'c-1', 'user-1', 'created', '创建概念', '2026-06-01T00:00:00.000Z');
      INSERT INTO mcp_tokens (token_id, name, token_hash, token_prefix, scoped_domain_ids_json, created_by_user_id, created_at, last_used_at, expires_at)
        VALUES ('legacy-token', '旧客户端', 'sha256:legacy', 'legacypr', '["d-1"]', 'user-1', '2026-06-01T00:00:00.000Z', NULL, NULL);
    `);
  } finally {
    db.close();
  }
  return vault.realDir;
}

describe("collab.sqlite 2.3.0 升版与历史证据八表（W1 / ADR-118）", () => {
  it("declares the 2.3.0 migration with the evidence DDL statements as registry metadata", () => {
    expect(COLLAB_SCHEMA_VERSION).toBe("2.3.0");
    expect(COLLAB_MIGRATIONS.map((m) => m.version)).toEqual(["2.1.0", "2.2.0", "2.3.0"]);
    // 注册清单为元数据：2.3.0 statements 与 COLLAB_DDL_STATEMENTS 同批，唯一执行路径是
    // COLLAB_DDL_STATEMENTS（openRaw 单事务一次），迁移登记不再重复执行
    const migration230 = COLLAB_MIGRATIONS.find((m) => m.version === "2.3.0");
    expect(migration230?.statements).toEqual(COLLAB_EVIDENCE_DDL_STATEMENTS);
    let evidenceBatches = 0;
    for (const ddl of COLLAB_DDL_STATEMENTS) {
      if (ddl === COLLAB_EVIDENCE_DDL_STATEMENTS[0]) evidenceBatches += 1;
    }
    expect(evidenceBatches).toBe(1);
    // 建表语句逐表与 declared_tables 对齐
    const created = COLLAB_EVIDENCE_DDL_STATEMENTS.flatMap(
      (statement) => statement.match(/CREATE TABLE IF NOT EXISTS (\w+)/g) ?? [],
    ).map((match) => match.replace("CREATE TABLE IF NOT EXISTS ", ""));
    expect(created).toEqual([...EVIDENCE_TABLES]);
  });

  it("creates all 8 evidence tables with constraints on fresh databases and registers 2.3.0", () => {
    const vault = createTempVault("cheeses-v37-collab-fresh-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    const tables = listTables(engine.db);
    for (const table of EVIDENCE_TABLES) {
      expect(tables).toContain(table);
    }
    // 既有权威表不动
    for (const table of [
      "org_users",
      "accounts",
      "auth_sessions",
      "mcp_tokens",
      "concept_revisions",
      "hash_audit_entries",
    ]) {
      expect(tables).toContain(table);
    }
    expect(migrationVersions(engine.db)).toContain("2.3.0");
    // 逐表断言关键列（DDL 真身抽查）
    expect(columnsOf(engine.db, "source_versions")).toEqual([
      "library_id",
      "source_sequence",
      "document_id",
      "relative_path",
      "content_hash",
      "batch_id",
      "initial_batch",
      "excerpt_count",
      "observed_at",
    ]);
    const recordColumns = columnsOf(engine.db, "evidence_records");
    expect(recordColumns).toContain("excerpt");
    expect(recordColumns).not.toContain("initial_batch");
    expect(columnsOf(engine.db, "evidence_groups")).toEqual(
      expect.arrayContaining(["input_set_hash", "output_ver", "analysis_status", "status"]),
    );
    expect(columnsOf(engine.db, "evidence_group_members")).toEqual([
      "group_id",
      "library_id",
      "evidence_id",
    ]);
    expect(columnsOf(engine.db, "evidence_events")).toEqual(
      expect.arrayContaining(["depends_on_event_id", "target_evidence_id", "source_sequence"]),
    );
    expect(columnsOf(engine.db, "source_sequence_counters")).toEqual([
      "library_id",
      "next_sequence",
    ]);
    expect(columnsOf(engine.db, "evidence_history_starts")).toEqual([
      "library_id",
      "started_at",
      "reason",
    ]);
    for (const table of EVIDENCE_TABLES) {
      const count = engine.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(count.n).toBe(0);
    }
  });

  it("enforces CHECK constraints on statuses, fingerprints, ranges and event shapes", () => {
    const vault = createTempVault("cheeses-v37-collab-checks-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    const mustThrow = (sql: string, ...params: Array<string | number>) => {
      expect(() => engine.db.prepare(sql).run(...params)).toThrow();
    };
    // 先建同库观察与记录，保证事件拒绝来自 CHECK 而非外键
    engine.db
      .prepare(
        `INSERT INTO source_versions (library_id, source_sequence, document_id, relative_path, content_hash, batch_id, initial_batch, excerpt_count, observed_at)
         VALUES ('lib-1', 1, 'doc-1', 'notes/早班.md', 'h', 'batch-1', 1, 1, '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    engine.db
      .prepare(
        `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
         VALUES ('ev-1', 'lib-1', 'doc-1', 1, 'h', 3, 3, 'r', '', 's', '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    engine.db
      .prepare(
        `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
         VALUES ('ev-2', 'lib-1', 'doc-1', 1, 'h', 4, 4, 'r2', '', 's2', '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    engine.db
      .prepare(
        `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, status, analysis_status, created_at, updated_at)
         VALUES ('grp-ck', 'lib-1', '主题', 'concept:x', 'valid', 'pending', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    // 成员先落，保证下面事件拒绝来自 CHECK 而非成员外键
    for (const id of ["ev-1", "ev-2"]) {
      engine.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-ck', 'lib-1', ?)",
        )
        .run(id);
    }
    mustThrow(
      "INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES ('lib-1', 0)",
    );
    mustThrow(
      `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, status, analysis_status, created_at, updated_at)
       VALUES ('grp-y', 'lib-1', '主题', 'concept:x', 'archived', 'pending', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
    );
    // 成功分析缺指纹被拒（CHECK 与共享 Schema 同口径）
    mustThrow(
      `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, status, analysis_status, created_at, updated_at)
       VALUES ('grp-z', 'lib-1', '主题', 'concept:x', 'valid', 'analyzed', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt_sha256, captured_at)
       VALUES ('ev-x', 'lib-1', 'doc-1', 1, 'h', 5, 3, 'r', 's', '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'guessed', 'proposed', 'ev-1', 1, '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'corrected', 'proposed', 'ev-1', 1, 'ev-1', 1, '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'corrected', 'proposed', 'ev-1', 1, 'ev-2', '2026-12-22T00:00:00.000Z')`,
    );
    // corrected 缺目标被拒（CHECK：非 observed 必须带目标）
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'corrected', 'proposed', 'ev-1', 1, '2026-12-22T00:00:00.000Z')`,
    );
    // observed 带目标被拒（CHECK：observed 与目标互斥）
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'observed', 'proposed', 'ev-1', 1, 'ev-2', 1, '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, depends_on_event_id, created_at)
       VALUES ('evt-x', 'lib-1', 'grp-ck', 'observed', 'proposed', 'ev-1', 1, 'evt-x', '2026-12-22T00:00:00.000Z')`,
    );
    // TEXT PRIMARY KEY 不自动拒 NULL：四个关键身份列显式 NOT NULL 并拒空串
    mustThrow(
      `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
       VALUES (NULL, 'lib-1', 'doc-1', 1, 'h', 7, 7, 'r3', '', 's3', '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
       VALUES ('', 'lib-1', 'doc-1', 1, 'h', 7, 7, 'r3', '', 's3', '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, created_at)
       VALUES (NULL, 'lib-1', 'grp-ck', 'observed', 'proposed', 'ev-1', 1, '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow(
      `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, created_at)
       VALUES ('', 'lib-1', 'grp-ck', 'observed', 'proposed', 'ev-1', 1, '2026-12-22T00:00:00.000Z')`,
    );
    mustThrow("INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES (NULL, 1)");
    mustThrow("INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES ('', 1)");
    mustThrow(
      `INSERT INTO evidence_history_starts (library_id, started_at, reason)
       VALUES (NULL, '2026-12-22T00:00:00.000Z', 'x')`,
    );
    mustThrow(
      `INSERT INTO evidence_history_starts (library_id, started_at, reason)
       VALUES ('', '2026-12-22T00:00:00.000Z', 'x')`,
    );
  });

  it("upgrades a data-bearing 2.2.0 collab.sqlite in place keeping every legacy row", () => {
    const realDir = makeLegacy220Vault("cheeses-v37-collab-legacy-");
    const engine = openEngine(realDir);
    const tables = listTables(engine.db);
    for (const table of EVIDENCE_TABLES) {
      expect(tables).toContain(table);
      const count = engine.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(count.n).toBe(0);
    }
    expect(migrationVersions(engine.db)).toEqual(["2.2.0", "2.3.0"]);
    // 旧令牌存活且 2.2.0 语义不变（NULL 永不过期）
    const token = engine.db
      .prepare(
        "SELECT name, last_used_at, expires_at FROM mcp_tokens WHERE token_id = 'legacy-token'",
      )
      .get() as { name: string; last_used_at: string | null; expires_at: string | null };
    expect(token.name).toBe("旧客户端");
    expect(token.last_used_at).toBeNull();
    expect(token.expires_at).toBeNull();
    // 概念证据与审计、活动、会话行逐条存活
    expect(
      (
        engine.db
          .prepare("SELECT snapshot_json FROM concept_revisions WHERE concept_id = 'c-1'")
          .get() as { snapshot_json: string }
      ).snapshot_json,
    ).toBe('{"name":"排练厅出票"}');
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS n FROM hash_audit_entries").get() as { n: number }).n,
    ).toBe(1);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS n FROM activity_events").get() as { n: number }).n,
    ).toBe(1);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS n FROM auth_sessions").get() as { n: number }).n,
    ).toBe(1);
  });

  it("keeps evidence data and migration rows stable across repeated opens", () => {
    const vault = createTempVault("cheeses-v37-collab-reopen-");
    tmpDirs.push(vault.dir);
    const first = openEngine(vault.realDir);
    first.db
      .prepare(
        "INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES ('lib-1', 2)",
      )
      .run();
    first.db
      .prepare(
        `INSERT INTO source_versions (library_id, source_sequence, document_id, relative_path, content_hash, batch_id, initial_batch, excerpt_count, observed_at)
         VALUES ('lib-1', 1, 'doc-1', 'notes/早班.md', 'sha256:a', 'batch-1', 1, 1, '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    first.db
      .prepare(
        `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
         VALUES ('ev-1', 'lib-1', 'doc-1', 1, 'sha256:a', 3, 3, 'range:a', '排练厅打印两张票。', 'sha256:x', '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    first.close();
    const second = openEngine(vault.realDir);
    expect(migrationVersions(second.db).filter((v) => v === "2.3.0")).toHaveLength(1);
    expect(
      (
        second.db
          .prepare("SELECT excerpt FROM evidence_records WHERE evidence_id = 'ev-1'")
          .get() as { excerpt: string }
      ).excerpt,
    ).toBe("排练厅打印两张票。");
    expect(
      (
        second.db.prepare("SELECT next_sequence FROM source_sequence_counters").get() as {
          next_sequence: number;
        }
      ).next_sequence,
    ).toBe(2);
    expect(
      (
        second.db
          .prepare("SELECT batch_id, initial_batch FROM source_versions WHERE source_sequence = 1")
          .get() as { batch_id: string; initial_batch: number }
      ).batch_id,
    ).toBe("batch-1");
  });

  it("rolls back the whole migration transaction on failure, closes the handle, and retries after the conflict is fixed", () => {
    const realDir = makeLegacy220Vault("cheeses-v37-collab-interrupted-");
    // 预置冲突表：evidence_records 已存在但缺列，迁移中的索引语句必失败
    const conflicting = openRawLegacyDb(realDir);
    conflicting.exec("CREATE TABLE evidence_records (x TEXT NOT NULL)");
    conflicting.close();

    expect(() => openEngine(realDir)).toThrow();
    // 回滚验证：事务里已建的其余新表与迁移账全部撤销，原 2.2.0 形态保留
    const afterFailure = new Database(collabPath(realDir));
    try {
      const tables = listTables(afterFailure);
      expect(tables).not.toContain("source_versions");
      expect(tables).not.toContain("evidence_groups");
      expect(tables).toContain("evidence_records"); // 冲突表仍原样存在
      expect(migrationVersions(afterFailure)).toEqual(["2.2.0"]);
      expect(
        (
          afterFailure
            .prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE token_id = 'legacy-token'")
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      afterFailure.close();
    }

    // 修复冲突后重试：原地升级成功，旧令牌与数据不丢
    const fix = openRawLegacyDb(realDir);
    fix.exec("DROP TABLE evidence_records");
    fix.close();
    const engine = openEngine(realDir);
    expect(migrationVersions(engine.db)).toEqual(["2.2.0", "2.3.0"]);
    for (const table of EVIDENCE_TABLES) {
      expect(listTables(engine.db)).toContain(table);
    }
    expect(
      engine.db.prepare("SELECT COUNT(*) AS n FROM mcp_tokens").get() as { n: number },
    ).toEqual({ n: 1 });
  });
});

describe("v3.7 历史证据表约束与快照（W1 结构验收）", () => {
  const TS = "2026-12-22T00:00:00.000Z";

  function insertObservation(
    engine: CollabSqliteEngine,
    sequence: number,
    excerptCount: number,
    initialBatch: number,
  ): void {
    engine.db
      .prepare(
        `INSERT INTO source_versions (library_id, source_sequence, document_id, relative_path, content_hash, batch_id, initial_batch, excerpt_count, observed_at)
         VALUES ('lib-1', ?, 'doc-1', 'notes/早班.md', 'sha256:a', 'batch-1', ?, ?, ?)`,
      )
      .run(sequence, initialBatch, excerptCount, TS);
  }

  function insertRecord(
    engine: CollabSqliteEngine,
    id: string,
    sequence: number,
    excerpt: string,
  ): void {
    engine.db
      .prepare(
        `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
         VALUES (?, 'lib-1', 'doc-1', ?, 'sha256:a', 3, 3, 'range:a', ?, ?, ?)`,
      )
      .run(id, sequence, excerpt, `sha256:${id}`, TS);
  }

  /** A→B→A 场景：三次观察三份片段；C 补充 A、D 修正 C→A 这一对。 */
  function seedEvidence(engine: CollabSqliteEngine): void {
    engine.db
      .prepare(
        "INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES ('lib-1', 4)",
      )
      .run();
    insertObservation(engine, 1, 1, 1);
    insertObservation(engine, 2, 1, 0);
    insertObservation(engine, 3, 1, 0);
    insertRecord(engine, "ev-a", 1, "排练厅打印两张票，早班怀疑卡纸。");
    insertRecord(engine, "ev-c", 2, "早晚班都查到任务重发，排除卡纸。");
    insertRecord(engine, "ev-d", 3, "只改早班，早班确实卡纸。");
    engine.db
      .prepare(
        `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, status, analysis_status, created_at, updated_at)
         VALUES ('grp-1', 'lib-1', '排练厅重复出票', 'concept:排练厅出票', 'needs_review', 'pending', ?, ?)`,
      )
      .run(TS, TS);
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-1', 'ev-a')",
      )
      .run();
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-1', 'ev-c')",
      )
      .run();
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-1', 'ev-d')",
      )
      .run();
    // evt-1：C 补充 A
    engine.db
      .prepare(
        `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at)
         VALUES ('evt-1', 'lib-1', 'grp-1', 'supplemented', 'structurally_valid', 'ev-c', 2, 'ev-a', 1, ?)`,
      )
      .run(TS);
    // evt-2：D 只修正 C→A 这一对（target=A 原始说法，依赖 evt-1）
    engine.db
      .prepare(
        `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, depends_on_event_id, created_at)
         VALUES ('evt-2', 'lib-1', 'grp-1', 'corrected', 'proposed', 'ev-d', 3, 'ev-a', 1, 'evt-1', ?)`,
      )
      .run(TS);
    engine.db
      .prepare(
        "INSERT INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES ('lib-1', 'set:a', 'ov1', ?)",
      )
      .run(TS);
    engine.db
      .prepare(
        "INSERT INTO evidence_history_starts (library_id, started_at, reason) VALUES ('lib-1', ?, 'restored-2.2.0-snapshot')",
      )
      .run(TS);
  }

  it("keeps the D-corrects-C→A pair queryable and rejects cross-library, forged or mismatched references", () => {
    const vault = createTempVault("cheeses-v37-collab-constraints-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    seedEvidence(engine);
    const pair = engine.db
      .prepare(
        `SELECT s.document_id, s.source_sequence FROM evidence_events e
         JOIN evidence_records s ON s.evidence_id = e.source_evidence_id
         WHERE e.event_id = 'evt-2' AND e.depends_on_event_id = 'evt-1'`,
      )
      .get() as { document_id: string; source_sequence: number } | undefined;
    expect(pair).toEqual({ document_id: "doc-1", source_sequence: 3 });
    // 合法 C→A 与 D 修正前一对（target=A、依赖 evt-1）都可查
    expect(
      engine.db
        .prepare(
          "SELECT event_type, source_evidence_id, target_evidence_id, target_sequence, depends_on_event_id FROM evidence_events WHERE event_id = 'evt-2'",
        )
        .get(),
    ).toEqual({
      event_type: "corrected",
      source_evidence_id: "ev-d",
      target_evidence_id: "ev-a",
      target_sequence: 1,
      depends_on_event_id: "evt-1",
    });

    // 同库成员引用成功（已随 seed 验证），跨库混组被复合外键拒绝
    expect(() =>
      engine.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-2', 'ev-a')",
        )
        .run(),
    ).toThrow();
    // 伪造编号拒绝
    expect(() =>
      engine.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-1', 'ev-x')",
        )
        .run(),
    ).toThrow();
    // 事件源引用库与序号不匹配拒绝（ev-a 属序号 1，谎报序号 2）
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at)
             VALUES ('evt-x', 'lib-1', 'grp-1', 'retested', 'proposed', 'ev-a', 2, 'ev-c', 2, ?)`,
        )
        .run(TS),
    ).toThrow();
    // corrected 缺目标拒绝（CHECK：非 observed 必须带目标；成员与记录外键均合法）
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, created_at)
             VALUES ('evt-n', 'lib-1', 'grp-1', 'corrected', 'proposed', 'ev-c', 2, ?)`,
        )
        .run(TS),
    ).toThrow();
    // 另建第二组与同库成员，验证事件两端的外键
    engine.db
      .prepare(
        `INSERT INTO source_versions (library_id, source_sequence, document_id, relative_path, content_hash, batch_id, initial_batch, excerpt_count, observed_at)
         VALUES ('lib-1', 4, 'doc-2', 'notes/晚班.md', 'sha256:d', 'batch-1', 0, 2, ?)`,
      )
      .run(TS);
    engine.db
      .prepare(
        `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, status, analysis_status, created_at, updated_at)
         VALUES ('grp-2', 'lib-1', '另一主题', 'concept:y', 'valid', 'pending', ?, ?)`,
      )
      .run(TS, TS);
    for (const [id, line, range] of [
      ["ev-p", 3, "range:p"],
      ["ev-q", 5, "range:q"],
    ] as const) {
      engine.db
        .prepare(
          `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
           VALUES (?, 'lib-1', 'doc-2', 4, 'sha256:d', ?, ?, ?, '', ?, ?)`,
        )
        .run(id, line, line, range, `sha256:${id}`, TS);
      engine.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-2', 'lib-1', ?)",
        )
        .run(id);
    }
    // corrected 指向同库非本组记录（ev-p 属 grp-2）被事件两端成员外键拒绝
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at)
             VALUES ('evt-m', 'lib-1', 'grp-1', 'corrected', 'proposed', 'ev-c', 2, 'ev-p', 4, ?)`,
        )
        .run(TS),
    ).toThrow();
    // 前序依赖跨组拒绝：evt-y 的源与目标均为 grp-2 合法成员，仅依赖 evt-1（grp-1）非法
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status, source_evidence_id, source_sequence, target_evidence_id, target_sequence, depends_on_event_id, created_at)
             VALUES ('evt-y', 'lib-1', 'grp-2', 'corrected', 'proposed', 'ev-p', 4, 'ev-q', 4, 'evt-1', ?)`,
        )
        .run(TS),
    ).toThrow();
    // 片段外键与源版本逐字对齐：真序号配伪造 document_id 拒绝
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
             VALUES ('ev-forged-doc', 'lib-1', 'doc-9', 1, 'sha256:a', 9, 9, 'range:f', '', 'sha256:f', ?)`,
        )
        .run(TS),
    ).toThrow();
    // 真序号配伪造 content_hash 拒绝
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
             VALUES ('ev-forged-hash', 'lib-1', 'doc-1', 1, 'sha256:fake', 9, 9, 'range:f2', '', 'sha256:f', ?)`,
        )
        .run(TS),
    ).toThrow();
    // 同库同文档同序号同行范围同哈希重复摘录：UNIQUE 幂等拦截
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
             VALUES ('ev-dup', 'lib-1', 'doc-1', 1, 'sha256:a', 3, 3, 'range:a', '', 'sha256:z', ?)`,
        )
        .run(TS),
    ).toThrow();
    // 片段必须指向已存在的观察（序号 9 不存在）
    expect(() =>
      engine.db
        .prepare(
          `INSERT INTO evidence_records (evidence_id, library_id, document_id, source_sequence, content_hash, start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at)
             VALUES ('ev-orphan', 'lib-1', 'doc-1', 9, 'sha256:a', 4, 4, 'range:b', '', 'sha256:o', ?)`,
        )
        .run(TS),
    ).toThrow();
    // 历史起点每库仅一条
    expect(() =>
      engine.db
        .prepare(
          "INSERT INTO evidence_history_starts (library_id, started_at, reason) VALUES ('lib-1', ?, 'again')",
        )
        .run(TS),
    ).toThrow();
  });

  it("keeps evidence tables and data in the sanitized snapshot while stripping auth_sessions", () => {
    const vault = createTempVault("cheeses-v37-collab-snapshot-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    engine.db
      .prepare(
        "INSERT INTO org_users (user_id, name, updated_at) VALUES ('user-1', '本机所有者', ?)",
      )
      .run(TS);
    engine.db
      .prepare(
        "INSERT INTO accounts (account_id, user_id, username, created_at) VALUES ('acc-1', 'user-1', 'owner', ?)",
      )
      .run(TS);
    engine.db
      .prepare(
        "INSERT INTO auth_sessions (session_id, account_id, expires_at, created_at) VALUES ('sess-1', 'acc-1', 9999999999999, 1000)",
      )
      .run();
    seedEvidence(engine);

    const snapshotPath = path.join(vault.dir, "collab-snapshot.sqlite");
    engine.exportSanitizedSnapshot(snapshotPath);
    const snapshot = new Database(snapshotPath);
    try {
      expect(listTables(snapshot)).toEqual(expect.arrayContaining([...EVIDENCE_TABLES]));
      expect(
        (snapshot.prepare("SELECT COUNT(*) AS n FROM auth_sessions").get() as { n: number }).n,
      ).toBe(0);
      expect(
        (snapshot.prepare("SELECT COUNT(*) AS n FROM accounts").get() as { n: number }).n,
      ).toBe(1);
      const counts: Record<string, number> = {};
      for (const table of EVIDENCE_TABLES) {
        counts[table] = (
          snapshot.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
        ).n;
      }
      expect(counts).toEqual({
        source_versions: 3,
        evidence_records: 3,
        evidence_groups: 1,
        evidence_group_members: 3,
        evidence_events: 2,
        evidence_watermarks: 1,
        source_sequence_counters: 1,
        evidence_history_starts: 1,
      });
      // 快照内成员仍受同库外键约束，历史数据可继续校验
      expect(() =>
        snapshot
          .prepare(
            "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('grp-1', 'lib-2', 'ev-a')",
          )
          .run(),
      ).toThrow();
    } finally {
      snapshot.close();
    }
  });
});
