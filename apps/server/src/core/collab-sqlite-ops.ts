import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ActivityEvent } from "@cheeses/shared";
import Database from "better-sqlite3";
import { getVaultRuntimePaths } from "../boot/sandbox.js";
import {
  COLLAB_DDL_STATEMENTS,
  COLLAB_MIGRATIONS,
  COLLAB_SCHEMA_VERSION,
} from "./collab-sqlite-schema.js";
import { chmod0600BestEffort, registerTestSqliteHandle, rmSyncWithRetry } from "./fs-retry.js";
import { parseJsonObject } from "./json-helpers.js";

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
    registerTestSqliteHandle(() => this.close(), this.dbPath);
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
    // 建表与前向迁移合并为单事务（DDL 在 SQLite 中可回滚）：任何语句失败（如旧库存在
    // 冲突表结构）都整体回滚——新表、补列与迁移账一并撤销；失败即关库避免悬置句柄，
    // 下次打开按原库形态重试；collab.sqlite 永不自动删除，旧库原地无损升版（ADR-118）。
    // DDL 唯一创建路径：全部建表语句只由 COLLAB_DDL_STATEMENTS 在此执行一次；
    // COLLAB_MIGRATIONS[].statements 仅为版本注册清单（元数据），不再重复执行。
    try {
      db.transaction(() => {
        for (const ddl of COLLAB_DDL_STATEMENTS) {
          db.exec(ddl);
        }
        for (const migration of COLLAB_MIGRATIONS) {
          for (const guard of migration.columnPresentGuards) {
            const columns = (
              db.pragma(`table_info("${guard.table}")`) as Array<{ name: string }>
            ).map((column) => column.name);
            if (!columns.includes(guard.column)) {
              db.exec(guard.statement);
            }
          }
        }
        db.prepare(
          "INSERT OR IGNORE INTO collab_schema_migrations (version, applied_at) VALUES (?, ?)",
        ).run(COLLAB_SCHEMA_VERSION, new Date().toISOString());
      })();
    } catch (error) {
      db.close();
      throw error;
    }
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

  getPrimaryOwnerUserId(): string | null {
    const row = this.db
      .prepare(
        `SELECT a.user_id FROM accounts a
         JOIN org_users u ON u.user_id = a.user_id
         WHERE a.system_role = 'owner' AND a.status = 'active' AND u.status = 'active'
         ORDER BY a.created_at ASC LIMIT 1`,
      )
      .get() as { user_id: string } | undefined;
    return row?.user_id ?? null;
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
    rmSyncWithRetry(destPath, { force: true });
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
    chmod0600BestEffort(destPath);
  }
}

export function insertActivityEvent(
  collab: CollabSqliteEngine,
  input: Omit<CollabActivityInput, "eventId"> & { readonly eventId?: string },
): string {
  const eventId = input.eventId ?? crypto.randomUUID();
  collab.recordActivityEvent({
    ...input,
    eventId,
  });
  return eventId;
}

export function listConceptActivityEvents(
  collab: CollabSqliteEngine,
  conceptId: string,
  limit = 50,
): ActivityEvent[] {
  const rows = collab.db
    .prepare(
      `SELECT a.event_id, a.target_kind, a.target_id, a.actor_user_id, a.event_type,
              a.summary, a.payload_json, a.created_at, u.name AS actor_name
       FROM activity_events a
       LEFT JOIN org_users u ON u.user_id = a.actor_user_id
       WHERE a.target_kind = 'concept' AND a.target_id = ?
       ORDER BY a.created_at DESC, a.rowid DESC
       LIMIT ?`,
    )
    .all(conceptId, limit) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const payload = parseJsonObject(row.payload_json, "activity_events.payload_json");
    const actorUserId = String(row.actor_user_id);
    const actorDisplay =
      typeof row.actor_name === "string" && row.actor_name.trim().length > 0
        ? row.actor_name
        : actorUserId === "local-owner"
          ? "本机所有者"
          : actorUserId;
    return {
      event_id: String(row.event_id),
      target_kind: String(row.target_kind),
      target_id: String(row.target_id),
      actor_user_id: actorUserId,
      actor_display: actorDisplay,
      event_type: String(row.event_type),
      summary: String(row.summary),
      payload,
      created_at: String(row.created_at),
    };
  });
}

export {
  type InsertChangeProposalInput,
  claimPendingProposalForApprove,
  expireStalePendingProposals,
  getChangeProposalById,
  getLatestSystemChangeCursor,
  insertChangeProposal,
  listChangeProposals,
  listSystemChangesSince,
  releaseClaimedProposal,
  updateChangeProposalStatus,
} from "./collab-proposal-ops.js";

export {
  createMcpToken,
  findActiveMcpTokenByHash,
  generateMcpTokenPlaintext,
  getMcpTokenById,
  hashMcpTokenPlaintext,
  listMcpTokens,
  mcpTokenRecordToInfo,
  revokeMcpToken,
  touchMcpTokenLastUsed,
} from "./collab-token-ops.js";
