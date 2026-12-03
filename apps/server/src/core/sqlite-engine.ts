import fs from "node:fs";
import path from "node:path";
import { type PendingConcept, type SyncLogEntry, SyncLogEntrySchema } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";
import { segmentTextForFts } from "./sqlite-fts.js";
import {
  existingIndexIsHealthy,
  indexFilePath,
  openInitializedDb,
  removeIndexFiles,
} from "./sqlite-health.js";
import {
  conceptChildRows,
  conceptFtsValues,
  conceptRowValues,
  documentRowValues,
  pendingRowValues,
  relationRowValues,
} from "./sqlite-rows.js";
import {
  ALL_TABLES_FOR_REBUILD,
  SCHEMA_META_KEYS,
  SYNC_LOGS_DEFAULT_LIMIT,
  SYNC_LOGS_RETENTION,
  conceptDomainsTable,
  conceptEvidenceTable,
  conceptPropertiesTable,
  conceptsTable,
  documentsTable,
  relationsTable,
  schemaMeta,
  syncLogsTable,
} from "./sqlite-schema.js";

interface FtsDocumentMatchRow {
  document_id: string;
  source_root: string;
  relative_path: string;
  title: string;
}

/**
 * Physical `.cheeses/index.sqlite` access layer (contract 06 §五 / ADR-041):
 * - Opens via `sqlite-health` (WAL + synchronous=NORMAL + busy_timeout=5000 + startup self-heal).
 * - Runtime read paths validate rows / catch SQLite corruption, mark `needs_rebuild="1"`, and
 *   invoke `onCorruptionDetected` so the store triggers a full rebuild from disk truth.
 * - Every write-through primitive is transaction-wrapped (nested calls become savepoints).
 */
export class SqliteIndexEngine {
  private readonly libraryRealDir: string;
  private readonly onCorruptionDetected?: () => void;
  private db: Database.Database;
  private ddb: BetterSQLite3Database;
  private needsRebuild = false;

  private constructor(
    libraryRealDir: string,
    db: Database.Database,
    onCorruptionDetected?: () => void,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.db = db;
    this.ddb = drizzle(db);
    this.onCorruptionDetected = onCorruptionDetected;
  }

  static open(libraryRealDir: string, onCorruptionDetected?: () => void): SqliteIndexEngine {
    const indexPath = indexFilePath(libraryRealDir);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    if (fs.existsSync(indexPath) && !existingIndexIsHealthy(indexPath)) {
      removeIndexFiles(indexPath);
    }
    return new SqliteIndexEngine(
      libraryRealDir,
      openInitializedDb(indexPath),
      onCorruptionDetected,
    );
  }

  isRebuildRequired(): boolean {
    return this.needsRebuild;
  }

  /**
   * ADR-041：运行时读索引遇坏数据行/SQLite 读异常时标记待重建（落盘 schema_meta.needs_rebuild="1"
   * + 内存置位），不崩掉当前查询并通知上层自动触发全量自愈重建。
   */
  markNeedsRebuild(reason: string): void {
    const alreadyMarked = this.needsRebuild;
    this.needsRebuild = true;
    try {
      this.setMetaValue(SCHEMA_META_KEYS.needsRebuild, "1");
    } catch {
      // 底层库已物理损坏时仍保留内存标记并通知重建
    }
    if (!alreadyMarked) {
      process.stderr.write(`[cheeses] 读索引遇坏数据行/异常，已自动标记重建：${reason}\n`);
      this.onCorruptionDetected?.();
    }
  }

  /** 遇坏行/损坏标记后整库丢弃重开，彻底清理物理坏页与非法数据行。 */
  private recreateCleanDatabase(): void {
    const indexPath = indexFilePath(this.libraryRealDir);
    try {
      this.db.close();
    } catch {
      // 损坏连接关闭失败不阻断重建
    }
    removeIndexFiles(indexPath);
    this.db = openInitializedDb(indexPath);
    this.ddb = drizzle(this.db);
    this.needsRebuild = false;
  }

  close(): void {
    this.db.close();
  }

  matchConceptIds(matchExpr: string, limit: number): string[] {
    try {
      const rows = this.db
        .prepare(
          "SELECT concept_id FROM fts_concepts WHERE fts_concepts MATCH ? ORDER BY rank LIMIT ?",
        )
        .all(matchExpr, limit) as Array<{ concept_id: unknown }>;
      const validIds = rows
        .map((row) => row?.concept_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (validIds.length !== rows.length) {
        this.markNeedsRebuild("fts_concepts 返回空或非法 concept_id 坏行");
      }
      return validIds;
    } catch (err) {
      this.markNeedsRebuild(err instanceof Error ? err.message : String(err));
      return [];
    }
  }

  matchDocuments(matchExpr: string, limit: number): FtsDocumentMatchRow[] {
    try {
      const rows = this.db
        .prepare(
          "SELECT document_id, source_root, relative_path, title FROM fts_documents WHERE fts_documents MATCH ? ORDER BY rank LIMIT ?",
        )
        .all(matchExpr, limit) as Array<Record<string, unknown>>;
      const valid: FtsDocumentMatchRow[] = [];
      for (const row of rows) {
        if (
          typeof row?.document_id === "string" &&
          row.document_id.length > 0 &&
          typeof row.source_root === "string" &&
          typeof row.relative_path === "string" &&
          typeof row.title === "string"
        ) {
          valid.push(row as unknown as FtsDocumentMatchRow);
        }
      }
      if (valid.length !== rows.length) this.markNeedsRebuild("fts_documents 返回非法坏行");
      return valid;
    } catch (err) {
      this.markNeedsRebuild(err instanceof Error ? err.message : String(err));
      return [];
    }
  }

  setMetaValue(key: string, value: string): void {
    this.ddb
      .insert(schemaMeta)
      .values({ key, value })
      .onConflictDoUpdate({ target: schemaMeta.key, set: { value } })
      .run();
  }

  /** Reads one schema_meta value (null when absent or persisted as empty string). */
  getMetaValue(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    const value = row?.value ?? "";
    return value.length > 0 ? value : null;
  }

  // --- M5 sync_logs (contract 06 §五.7): 运行流水，跨 rebuild 保留 ---

  appendSyncLog(entry: Omit<SyncLogEntry, "id">): SyncLogEntry {
    return this.tx(() => {
      const inserted = this.ddb
        .insert(syncLogsTable)
        .values({
          trigger: entry.trigger,
          startedAt: entry.started_at,
          durationMs: entry.duration_ms,
          status: entry.status,
          summary: entry.summary,
        })
        .returning({ id: syncLogsTable.id })
        .get();
      this.db
        .prepare(
          "DELETE FROM sync_logs WHERE id NOT IN (SELECT id FROM sync_logs ORDER BY started_at DESC, id DESC LIMIT ?)",
        )
        .run(SYNC_LOGS_RETENTION);
      return { id: inserted.id, ...entry };
    });
  }

  /** Recent sync ledger rows ordered `started_at DESC`, skipping & flagging corrupt rows (ADR-041). */
  listRecentSyncLogs(limit: number = SYNC_LOGS_DEFAULT_LIMIT): SyncLogEntry[] {
    try {
      const rows = this.db
        .prepare(
          "SELECT id, trigger, started_at, duration_ms, status, summary FROM sync_logs ORDER BY started_at DESC, id DESC LIMIT ?",
        )
        .all(limit) as Array<Record<string, unknown>>;
      const entries: SyncLogEntry[] = [];
      let corruptFound = false;
      for (const row of rows) {
        const parsed = SyncLogEntrySchema.safeParse(row);
        if (parsed.success) entries.push(parsed.data);
        else corruptFound = true;
      }
      if (corruptFound) this.markNeedsRebuild("sync_logs 存在 schema 非法坏行");
      return entries;
    } catch (err) {
      this.markNeedsRebuild(err instanceof Error ? err.message : String(err));
      return [];
    }
  }

  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // --- Write-through primitives ---

  writeDocument(doc: RuntimeDocument): void {
    const row = documentRowValues(doc);
    this.tx(() => {
      this.ddb.delete(documentsTable).where(eq(documentsTable.id, row.id)).run();
      this.ddb
        .delete(documentsTable)
        .where(
          and(
            eq(documentsTable.sourceRoot, row.sourceRoot),
            eq(documentsTable.relativePath, row.relativePath),
          ),
        )
        .run();
      this.ddb.insert(documentsTable).values(row).run();
      this.db.prepare("DELETE FROM fts_documents WHERE document_id = ?").run(row.id);
      if (row.mountStatus === "mounted" && row.excludedByBlacklist === 0) {
        this.db
          .prepare(
            "INSERT INTO fts_documents (document_id, source_root, relative_path, title, body_text) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            row.id,
            row.sourceRoot,
            segmentTextForFts(row.relativePath),
            segmentTextForFts(row.title),
            segmentTextForFts(doc.content_markdown ?? ""),
          );
      }
    });
  }

  deleteDocument(id: string): void {
    this.tx(() => {
      this.ddb.delete(documentsTable).where(eq(documentsTable.id, id)).run();
      this.db.prepare("DELETE FROM fts_documents WHERE document_id = ?").run(id);
    });
  }

  writeConcept(record: RuntimeConcept): void {
    const child = conceptChildRows(record);
    const fts = conceptFtsValues(record);
    this.tx(() => {
      this.ddb.delete(conceptsTable).where(eq(conceptsTable.id, record.concept.id)).run();
      this.ddb.insert(conceptsTable).values(conceptRowValues(record)).run();
      for (const row of child.domainRows) {
        this.ddb.insert(conceptDomainsTable).values(row).run();
      }
      for (const row of child.propertyRows) {
        this.ddb.insert(conceptPropertiesTable).values(row).run();
      }
      for (const row of child.evidenceRows) {
        this.ddb.insert(conceptEvidenceTable).values(row).run();
      }
      this.db.prepare("DELETE FROM fts_concepts WHERE concept_id = ?").run(record.concept.id);
      this.db
        .prepare(
          "INSERT INTO fts_concepts (concept_id, name, aliases_text, summary, key_points_text, tags_text, properties_text) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          fts.conceptId,
          fts.name,
          fts.aliasesText,
          fts.summary,
          fts.keyPointsText,
          fts.tagsText,
          fts.propertiesText,
        );
    });
  }

  deleteConcept(id: string): void {
    this.tx(() => {
      this.ddb.delete(conceptsTable).where(eq(conceptsTable.id, id)).run();
      this.db.prepare("DELETE FROM fts_concepts WHERE concept_id = ?").run(id);
    });
  }

  writeRelation(rel: RuntimeRelation): void {
    this.tx(() => {
      this.ddb.delete(relationsTable).where(eq(relationsTable.id, rel.id)).run();
      this.ddb.insert(relationsTable).values(relationRowValues(rel)).run();
    });
  }

  deleteRelation(id: string): void {
    this.ddb.delete(relationsTable).where(eq(relationsTable.id, id)).run();
  }

  replacePendingAll(items: readonly PendingConcept[]): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM pending_concepts").run();
      const insert = this.db.prepare(
        "INSERT INTO pending_concepts (pending_key, name, normalized_name, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?)",
      );
      const now = new Date().toISOString();
      for (const item of items) {
        const row = pendingRowValues(item, now);
        insert.run(
          row.pendingKey,
          row.name,
          row.normalizedName,
          row.evidenceJson,
          row.discoveredAt,
        );
      }
    });
  }

  upsertPending(item: PendingConcept): void {
    const row = pendingRowValues(item, new Date().toISOString());
    this.db
      .prepare(
        "INSERT OR REPLACE INTO pending_concepts (pending_key, name, normalized_name, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(row.pendingKey, row.name, row.normalizedName, row.evidenceJson, row.discoveredAt);
  }

  deletePending(pendingKey: string): void {
    this.db.prepare("DELETE FROM pending_concepts WHERE pending_key = ?").run(pendingKey);
  }

  /**
   * Full rebuild: wipes truth-projection tables (preserving `sync_logs` on healthy cycles);
   * if runtime corruption was flagged (`needsRebuild`), discards and recreates the SQLite file first.
   */
  clearAndMirror(
    documents: Iterable<RuntimeDocument>,
    concepts: Iterable<RuntimeConcept>,
    relations: Iterable<RuntimeRelation>,
    meta?: { readonly ontologyVersion: string; readonly lastSyncedAt: string },
  ): void {
    if (this.needsRebuild) {
      this.recreateCleanDatabase();
    }
    this.tx(() => {
      for (const table of ALL_TABLES_FOR_REBUILD) {
        this.db.prepare(`DELETE FROM "${table}"`).run();
      }
      for (const doc of documents) {
        this.writeDocument(doc);
      }
      for (const record of concepts) {
        this.writeConcept(record);
      }
      for (const rel of relations) {
        this.writeRelation(rel);
      }
      if (meta) {
        this.setMetaValue(SCHEMA_META_KEYS.ontologyVersion, meta.ontologyVersion);
        this.setMetaValue(SCHEMA_META_KEYS.lastSyncedAt, meta.lastSyncedAt);
      }
      this.setMetaValue(SCHEMA_META_KEYS.needsRebuild, "0");
      this.needsRebuild = false;
    });
  }
}
