import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { rmSyncWithRetry } from "./fs-retry.js";
import { DISCOVERY_JOBS_DDL_STATEMENTS } from "./sqlite-ai-schema.js";
import { PASSAGE_SCHEMA_DDL_STATEMENTS } from "./sqlite-passage-schema.js";
import {
  SCHEMA_DDL_STATEMENTS,
  SCHEMA_META_KEYS,
  SCHEMA_VERSION,
  UPGRADABLE_SCHEMA_VERSIONS,
} from "./sqlite-schema.js";

const INDEX_DIR_NAME = ".cheeses";
const INDEX_FILE_NAME = "index.sqlite";

/**
 * `.cheeses/index.sqlite` 物理文件生命周期与健康自检（AC-R6-01 / ADR-041）：
 * - 连接强制开启 WAL、synchronous=NORMAL、busy_timeout=5000、foreign_keys=ON；
 * - 启动校验 `PRAGMA quick_check`、`schema_version` 与运行期损坏标记 `needs_rebuild`；
 * - 任一异常整文件（含 `-wal`/`-shm`）安全丢弃，由上层 `rebuildFromDisk` 从真身全量重建；
 * - v1.3（ADR-073）：`schema_version` 为已知历史版本（"1.0.0"）时**原地升版**——
 *   派生门禁列收口为 `documents.ai_batch_allowed / concepts.mcp_accessible` 并重建
 *   `idx_concepts_mcp_gate`，运行态表（sync_logs / ai_runs / pending_concepts(llm_discovery)
 *   / synonym_clusters / pending_relations / wiki_drafts / ai_audit_logs）与
 *   `documents.pii_tagged` 完整保留（契约 06 §五 / §5.3 升版保留边界）。
 */

export function indexFilePath(libraryRealDir: string): string {
  return path.join(libraryRealDir, INDEX_DIR_NAME, INDEX_FILE_NAME);
}

export function removeIndexFiles(indexPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSyncWithRetry(`${indexPath}${suffix}`, { force: true });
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
 * v1.3.0 必备表与增量列签名（契约 06 §5.1/§5.2）：防历史旧版索引缺关键列逃过
 * `schema_version` 核验导致 `openInitializedDb` 建索引崩溃。
 */
const REQUIRED_TABLE_COLUMNS: ReadonlyArray<readonly [string, readonly string[]]> = [
  [
    "documents",
    [
      "resolved_domain_ids_json",
      "ai_batch_allowed",
      "pii_tagged",
      "pii_hit_summary",
      "author_user_id",
    ],
  ],
  ["concepts", ["mcp_accessible", "created_by_user_id", "updated_by_user_id"]],
  ["pending_concepts", ["origin", "run_id", "draft_key_points_json", "owner_user_id"]],
  ["ai_runs", ["run_id", "job_id"]],
  ["synonym_clusters", ["cluster_id"]],
  ["pending_relations", ["pending_rel_id"]],
  ["wiki_drafts", ["draft_id"]],
  ["ai_audit_logs", ["id", "category", "correlation_id"]],
  ["discovery_jobs", ["job_id", "status", "phase", "committed_docs", "doc_errors_json"]],
  ["discovery_chunk_cache", ["doc_hash", "chunk_index", "model_id", "prompt_ver", "payload_json"]],
  [
    "passages",
    [
      "passage_id",
      "document_id",
      "doc_content_hash",
      "passage_kind",
      "start_line",
      "end_line",
      "anchors_json",
      "event_date",
    ],
  ],
  ["fts_passages", ["passage_id", "document_id", "heading_text", "body_segmented", "anchors_text"]],
  [
    "passage_links_index",
    ["link_id", "relation_type", "status", "source_document_id", "target_document_id"],
  ],
];

function tableColumns(db: Database.Database, table: string): Set<string> {
  const rows = db.pragma(`table_info("${table}")`) as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function hasRequiredSchemaSignature(db: Database.Database): boolean {
  for (const [table, requiredCols] of REQUIRED_TABLE_COLUMNS) {
    const colSet = tableColumns(db, table);
    if (colSet.size === 0) {
      return false;
    }
    for (const col of requiredCols) {
      if (!colSet.has(col)) {
        return false;
      }
    }
  }
  return true;
}

function readSchemaVersion(db: Database.Database): string | null {
  const versionRow = db
    .prepare("SELECT value FROM schema_meta WHERE key = ?")
    .get(SCHEMA_META_KEYS.schemaVersion) as { value: string } | undefined;
  return versionRow?.value ?? null;
}

/**
 * 已知历史版本（v1.0.0）→ v1.3.0 原地升版（ADR-073，契约 06 §五）：
 * 仅动真身投影列，**零运行态表触碰**——
 * 1. `documents` 增 `ai_batch_allowed`（默认 0，重算归投影重建）；
 * 2. `concepts` 增 `mcp_accessible`（默认 0，Fail-Closed）；
 * 3. 重建 `idx_concepts_mcp_gate`（换列）后 DROP 旧列 `ai_accessible_all`（零兼容层）；
 * 4. `schema_version` 写 "1.3.0"。
 * `pii_tagged / pii_hit_summary` 与全部运行态表原样保留。失败抛错交由调用方丢弃重建。
 */
function upgradeLegacyIndexInPlace(indexPath: string): void {
  const db = new Database(indexPath);
  try {
    db.pragma("foreign_keys = OFF");
    const migrate = db.transaction(() => {
      const docCols = tableColumns(db, "documents");
      if (!docCols.has("ai_batch_allowed")) {
        db.exec("ALTER TABLE documents ADD COLUMN ai_batch_allowed INTEGER NOT NULL DEFAULT 0");
      }
      const conceptCols = tableColumns(db, "concepts");
      if (!conceptCols.has("mcp_accessible")) {
        db.exec("ALTER TABLE concepts ADD COLUMN mcp_accessible INTEGER NOT NULL DEFAULT 0");
      }
      // 旧门禁索引引用 ai_accessible_all，必须先摘索引再摘旧列（零兼容层，全链消灭旧列名）。
      db.exec("DROP INDEX IF EXISTS idx_concepts_mcp_gate");
      if (conceptCols.has("ai_accessible_all")) {
        db.exec("ALTER TABLE concepts DROP COLUMN ai_accessible_all");
      }
      if (docCols.has("ai_accessible_all")) {
        db.exec("ALTER TABLE documents DROP COLUMN ai_accessible_all");
      }
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_concepts_mcp_gate ON concepts(lifecycle, certification, format_status, mcp_accessible)",
      );
      const pendingCols = tableColumns(db, "pending_concepts");
      if (!pendingCols.has("draft_key_points_json")) {
        db.exec(
          "ALTER TABLE pending_concepts ADD COLUMN draft_key_points_json TEXT NOT NULL DEFAULT '[]'",
        );
      }
      if (!pendingCols.has("owner_user_id")) {
        db.exec("ALTER TABLE pending_concepts ADD COLUMN owner_user_id TEXT");
      }
      if (!docCols.has("author_user_id")) {
        db.exec("ALTER TABLE documents ADD COLUMN author_user_id TEXT");
      }
      if (!conceptCols.has("created_by_user_id")) {
        db.exec("ALTER TABLE concepts ADD COLUMN created_by_user_id TEXT");
      }
      if (!conceptCols.has("updated_by_user_id")) {
        db.exec("ALTER TABLE concepts ADD COLUMN updated_by_user_id TEXT");
      }
      // v2.1 M19（契约 06 §6.1）：ai_audit_logs 增 correlation_id + 串联索引（pragma 守卫幂等补列）。
      const auditCols = tableColumns(db, "ai_audit_logs");
      if (auditCols.size > 0 && !auditCols.has("correlation_id")) {
        db.exec("ALTER TABLE ai_audit_logs ADD COLUMN correlation_id TEXT NOT NULL DEFAULT ''");
      }
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_ai_audit_correlation ON ai_audit_logs(correlation_id)",
      );
      // v3.0 M22（ADR-102 / VAL-16）：ai_runs 增 job_id，建 discovery_jobs 与 discovery_chunk_cache。
      const aiRunsCols = tableColumns(db, "ai_runs");
      if (aiRunsCols.size > 0 && !aiRunsCols.has("job_id")) {
        db.exec("ALTER TABLE ai_runs ADD COLUMN job_id TEXT");
      }
      for (const ddl of DISCOVERY_JOBS_DDL_STATEMENTS) {
        db.exec(ddl);
      }
      // v3.6 M35（ADR-111）：原地升版补建 passages / fts_passages / passage_links_index。
      for (const ddl of PASSAGE_SCHEMA_DDL_STATEMENTS) {
        db.exec(ddl);
      }
      db.prepare("UPDATE schema_meta SET value = ? WHERE key = ?").run(
        SCHEMA_VERSION,
        SCHEMA_META_KEYS.schemaVersion,
      );
    });
    migrate();
  } finally {
    db.close();
  }
}

/**
 * 启动前守门：索引文件可安全打开返回 true；不可安全打开返回 false（调用方整文件丢弃）。
 * v1.3 起对已知历史版本先原地升版再校验签名（运行态表与 pii 标记零丢失）。
 */
export function prepareIndexForOpen(indexPath: string): boolean {
  if (!fs.existsSync(indexPath)) {
    return true;
  }
  let probe: Database.Database | undefined;
  try {
    probe = new Database(indexPath, { readonly: true });
    const quickCheck = probe.pragma("quick_check", { simple: true }) as unknown;
    if (quickCheck !== "ok") {
      return false;
    }
    const version = readSchemaVersion(probe);
    if (version === SCHEMA_VERSION) {
      const rebuildRow = probe
        .prepare("SELECT value FROM schema_meta WHERE key = ?")
        .get(SCHEMA_META_KEYS.needsRebuild) as { value: string } | undefined;
      if (rebuildRow?.value === "1") {
        return false;
      }
      return hasRequiredSchemaSignature(probe);
    }
    if (version !== null && UPGRADABLE_SCHEMA_VERSIONS.includes(version)) {
      probe.close();
      probe = undefined;
      upgradeLegacyIndexInPlace(indexPath);
      probe = new Database(indexPath, { readonly: true });
      return hasRequiredSchemaSignature(probe);
    }
    return false;
  } catch {
    return false;
  } finally {
    probe?.close();
  }
}
