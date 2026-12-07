import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getVaultRuntimePaths } from "../boot/sandbox.js";
import { COLLAB_DDL_STATEMENTS, COLLAB_SCHEMA_VERSION } from "./collab-sqlite-schema.js";

export interface CollabRevisionInput {
  readonly conceptId: string;
  readonly fileSha256: string;
  readonly snapshotJson: string;
  readonly createdAt: string;
}

export interface CollabActivityInput {
  readonly eventId: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly actorUserId: string;
  readonly eventType: string;
  readonly summary: string;
  readonly payloadJson: string;
  readonly createdAt: string;
}

export interface CollabCursorInput {
  readonly family: string;
  readonly entityId: string;
  readonly updatedAt: string;
}

/**
 * `.cheeses/collab.sqlite` 协作事务权威库管理层（ADR-088 / 契约 06 §6.1）：
 * - 与 `.cheeses/index.sqlite` 物理隔离，永不自动删除；
 * - 开启 `WAL + synchronous=NORMAL + busy_timeout=5000 + foreign_keys=ON`；
 * - 支撑单事务写入 `concept_revisions`（滚动保留最近 20 条）、`activity_events`、
 *   `hash_audit_entries` 与 `system_change_cursors`。
 */
export class CollabSqliteEngine {
  readonly dbPath: string;
  private _db: Database.Database;

  private constructor(dbPath: string, db: Database.Database) {
    this.dbPath = dbPath;
    this._db = db;
  }

  get db(): Database.Database {
    return this._db;
  }

  private static openRaw(collabSqlitePath: string): Database.Database {
    const db = new Database(collabSqlitePath);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("busy_timeout = 5000");
    db.pragma("foreign_keys = ON");
    for (const ddl of COLLAB_DDL_STATEMENTS) {
      db.exec(ddl);
    }
    db.prepare(
      "INSERT OR IGNORE INTO collab_schema_migrations (version, applied_at) VALUES (?, ?)",
    ).run(COLLAB_SCHEMA_VERSION, new Date().toISOString());
    return db;
  }

  static open(libraryRealDir: string): CollabSqliteEngine {
    const { cheesesDir, collabSqlitePath } = getVaultRuntimePaths(libraryRealDir);
    fs.mkdirSync(cheesesDir, { recursive: true });
    return new CollabSqliteEngine(collabSqlitePath, CollabSqliteEngine.openRaw(collabSqlitePath));
  }

  reopen(): void {
    if (this._db.open) {
      this._db.close();
    }
    this._db = CollabSqliteEngine.openRaw(this.dbPath);
  }

  close(): void {
    if (this._db.open) {
      this._db.close();
    }
  }

  countAccounts(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM accounts").get() as {
      count: number;
    };
    return row.count;
  }

  countActiveOwners(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM accounts a
         JOIN org_users u ON u.user_id = a.user_id
         WHERE a.system_role = 'owner' AND a.status = 'active' AND u.status = 'active'`,
      )
      .get() as { count: number };
    return row.count;
  }

  recordConceptRevision(input: CollabRevisionInput): void {
    this.db
      .prepare(
        `INSERT INTO concept_revisions (concept_id, file_sha256, snapshot_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.conceptId, input.fileSha256, input.snapshotJson, input.createdAt);
    this.db
      .prepare(
        `DELETE FROM concept_revisions
         WHERE concept_id = ?
           AND rev_id NOT IN (
             SELECT rev_id FROM concept_revisions
             WHERE concept_id = ?
             ORDER BY rev_id DESC
             LIMIT 20
           )`,
      )
      .run(input.conceptId, input.conceptId);
  }

  getConceptRevisionBySha(conceptId: string, fileSha256: string): string | null {
    const row = this.db
      .prepare(
        `SELECT snapshot_json FROM concept_revisions
         WHERE concept_id = ? AND file_sha256 = ?
         ORDER BY rev_id DESC LIMIT 1`,
      )
      .get(conceptId, fileSha256) as { snapshot_json: string } | undefined;
    return row?.snapshot_json ?? null;
  }

  recordActivityEvent(input: CollabActivityInput): void {
    this.db
      .prepare(
        `INSERT INTO activity_events (
           event_id, target_kind, target_id, actor_user_id, event_type, summary, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        input.targetKind,
        input.targetId,
        input.actorUserId,
        input.eventType,
        input.summary,
        input.payloadJson,
        input.createdAt,
      );
  }

  recordSystemChangeCursor(input: CollabCursorInput): number {
    const result = this.db
      .prepare("INSERT INTO system_change_cursors (family, entity_id, updated_at) VALUES (?, ?, ?)")
      .run(input.family, input.entityId, input.updatedAt);
    return Number(result.lastInsertRowid);
  }

  /**
   * 维护锁内执行 `VACUUM INTO` 导出脱敏协作快照（剔除 `auth_sessions`），供整包备份调用。
   */
  exportSanitizedSnapshot(destPath: string): void {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.rmSync(destPath, { force: true });
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
    const snapshotDb = new Database(destPath);
    try {
      snapshotDb.pragma("journal_mode = DELETE");
      snapshotDb.exec("DELETE FROM auth_sessions");
      snapshotDb.exec("VACUUM");
    } finally {
      snapshotDb.close();
    }
    fs.chmodSync(destPath, 0o600);
  }
}
