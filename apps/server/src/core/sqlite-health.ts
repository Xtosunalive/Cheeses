import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { SCHEMA_DDL_STATEMENTS, SCHEMA_META_KEYS, SCHEMA_VERSION } from "./sqlite-schema.js";

const INDEX_DIR_NAME = ".cheeses";
const INDEX_FILE_NAME = "index.sqlite";

/**
 * `.cheeses/index.sqlite` 物理文件生命周期与健康自检（AC-R6-01 / ADR-041）：
 * - 连接强制开启 WAL、synchronous=NORMAL、busy_timeout=5000、foreign_keys=ON；
 * - 启动校验 `PRAGMA quick_check`、`schema_version` 与运行期损坏标记 `needs_rebuild`；
 * - 任一异常整文件（含 `-wal`/`-shm`）安全丢弃，由上层 `rebuildFromDisk` 从真身全量重建。
 */

export function indexFilePath(libraryRealDir: string): string {
  return path.join(libraryRealDir, INDEX_DIR_NAME, INDEX_FILE_NAME);
}

export function removeIndexFiles(indexPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(`${indexPath}${suffix}`, { force: true });
  }
}

export function openInitializedDb(indexPath: string): Database.Database {
  const db = new Database(indexPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  for (const ddl of SCHEMA_DDL_STATEMENTS) {
    db.exec(ddl);
  }
  const seed = db.prepare("INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?, ?)");
  seed.run(SCHEMA_META_KEYS.schemaVersion, SCHEMA_VERSION);
  seed.run(SCHEMA_META_KEYS.ontologyVersion, "1");
  seed.run(SCHEMA_META_KEYS.lastSyncedAt, "");
  seed.run(SCHEMA_META_KEYS.needsRebuild, "0");
  return db;
}

/**
 * v1.0.0 必备表与增量列签名（契约 06 §5.1/§5.2）：防历史上同为 "1.0.0" 的旧版索引
 * （缺 `ai_accessible_all` / `resolved_domain_ids_json` / `origin` 或 5 张 AI 表）
 * 逃过 `schema_version` 核验导致 `openInitializedDb` 建索引崩溃。
 */
const REQUIRED_TABLE_COLUMNS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["documents", ["resolved_domain_ids_json", "ai_accessible_all", "pii_tagged", "pii_hit_summary"]],
  ["concepts", ["ai_accessible_all"]],
  ["pending_concepts", ["origin", "run_id"]],
  ["ai_runs", ["run_id"]],
  ["synonym_clusters", ["cluster_id"]],
  ["pending_relations", ["pending_rel_id"]],
  ["wiki_drafts", ["draft_id"]],
  ["ai_audit_logs", ["id", "category"]],
];

function hasRequiredSchemaSignature(db: Database.Database): boolean {
  for (const [table, requiredCols] of REQUIRED_TABLE_COLUMNS) {
    const rows = db.pragma(`table_info("${table}")`) as Array<{ name: string }>;
    if (rows.length === 0) {
      return false;
    }
    const colSet = new Set(rows.map((r) => r.name));
    for (const col of requiredCols) {
      if (!colSet.has(col)) {
        return false;
      }
    }
  }
  return true;
}

export function existingIndexIsHealthy(indexPath: string): boolean {
  let probe: Database.Database | undefined;
  try {
    probe = new Database(indexPath, { readonly: true });
    const quickCheck = probe.pragma("quick_check", { simple: true }) as unknown;
    if (quickCheck !== "ok") {
      return false;
    }
    const versionRow = probe
      .prepare("SELECT value FROM schema_meta WHERE key = ?")
      .get(SCHEMA_META_KEYS.schemaVersion) as { value: string } | undefined;
    if (versionRow?.value !== SCHEMA_VERSION) {
      return false;
    }
    const rebuildRow = probe
      .prepare("SELECT value FROM schema_meta WHERE key = ?")
      .get(SCHEMA_META_KEYS.needsRebuild) as { value: string } | undefined;
    if (rebuildRow?.value === "1") {
      return false;
    }
    return hasRequiredSchemaSignature(probe);
  } catch {
    return false;
  } finally {
    probe?.close();
  }
}
