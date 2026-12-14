import fs from "node:fs";
import path from "node:path";
import type { PendingConcept, SyncLogEntry } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { registerTestSqliteHandle } from "./fs-retry.js";
import { logger } from "./logger.js";
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";
import {
  appendSyncLogOp,
  listRecentSyncLogsOp,
  replacePendingAllOp,
  upsertPendingOp,
} from "./sqlite-ai-ops.js";
import { SqliteAiProposalEngine } from "./sqlite-ai-proposal-engine.js";
import { SqliteDiscoveryJobEngine } from "./sqlite-discovery-jobs-ops.js";
import { segmentTextForFts } from "./sqlite-fts.js";
import {
  indexFilePath,
  openInitializedDb,
  prepareIndexForOpen,
  removeIndexFiles,
} from "./sqlite-health.js";
import {
  SqlitePassageEngine,
  deleteDocumentPassagesOp,
  upsertDocumentPassagesOp,
} from "./sqlite-passage-ops.js";
import {
  conceptChildRows,
  conceptFtsValues,
  conceptRowValues,
  documentRowValues,
  relationRowValues,
} from "./sqlite-rows.js";
import {
  ALL_TABLES_FOR_REBUILD,
  SCHEMA_META_KEYS,
  SYNC_LOGS_DEFAULT_LIMIT,
  conceptDomainsTable,
  conceptEvidenceTable,
  conceptPropertiesTable,
  conceptsTable,
  documentsTable,
  relationsTable,
  schemaMeta,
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
 * - M9 AI 提案与 AI 运行态原语由 `SqliteAiProposalEngine` 组合件提供，经自绑定别名转发
 *   （公开方法名与行为不变，见 sqlite-ai-proposal-engine.ts）。
 */
export class SqliteIndexEngine {
  private readonly libraryRealDir: string;
  private readonly onCorruptionDetected?: () => void;
  private db: Database.Database;
  private ddb: BetterSQLite3Database;
  private needsRebuild = false;
  /** M9 提案/AI 运行态组合件（箭头方法自绑定，惰性取当前连接；须先于下方别名字段声明）。 */
  private readonly proposals = new SqliteAiProposalEngine(
    () => this.db,
    (reason) => this.markNeedsRebuild(reason),
  );
  /** v3.0 M22 异步发现作业与 v3.6 M35 原段索引组合件（惰性取当前连接）。 */
  readonly discoveryJobs = new SqliteDiscoveryJobEngine(() => this.db);
  readonly passages = new SqlitePassageEngine(() => this.db);

  private constructor(
    libraryRealDir: string,
    db: Database.Database,
    onCorruptionDetected?: () => void,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.db = db;
    this.ddb = drizzle(db);
    this.onCorruptionDetected = onCorruptionDetected;
    registerTestSqliteHandle(() => this.close(), indexFilePath(this.libraryRealDir));
  }

  static open(libraryRealDir: string, onCorruptionDetected?: () => void): SqliteIndexEngine {
    const indexPath = indexFilePath(libraryRealDir);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    if (fs.existsSync(indexPath) && !prepareIndexForOpen(indexPath)) {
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
      logger.warn({ reason }, "读索引遇坏数据行/异常，已自动标记重建");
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
    if (this.db.open) {
      this.db.close();
    }
  }

  matchConceptIds(matchExpr: string, limit: number, offset = 0): string[] {
    try {
      const rows = this.db
        .prepare(
          "SELECT concept_id FROM fts_concepts WHERE fts_concepts MATCH ? ORDER BY rank LIMIT ? OFFSET ?",
        )
        .all(matchExpr, limit, Math.max(0, offset)) as Array<{ concept_id: unknown }>;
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
    return this.tx(() => appendSyncLogOp(this.db, this.ddb, entry));
  }

  listRecentSyncLogs(limit: number = SYNC_LOGS_DEFAULT_LIMIT): SyncLogEntry[] {
    return listRecentSyncLogsOp(this.db, limit, (reason) => this.markNeedsRebuild(reason));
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
      upsertDocumentPassagesOp(this.db, doc);
    });
  }

  deleteDocument(id: string): void {
    this.tx(() => {
      this.ddb.delete(documentsTable).where(eq(documentsTable.id, id)).run();
      this.db.prepare("DELETE FROM fts_documents WHERE document_id = ?").run(id);
      deleteDocumentPassagesOp(this.db, id);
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
    this.tx(() => replacePendingAllOp(this.db, items));
  }

  upsertPending(item: PendingConcept): void {
    upsertPendingOp(this.db, item);
  }

  deletePending(pendingKey: string): void {
    this.db.prepare("DELETE FROM pending_concepts WHERE pending_key = ?").run(pendingKey);
  }

  // --- v1.0 AI 提案与审计 + M9 提案写读原语（自绑定别名转发，方法名与行为不变） ---

  pruneSupersededLlmPendings = this.proposals.pruneSupersededLlmPendings;
  pruneExpiredAuditLogs = this.proposals.pruneExpiredAuditLogs;
  appendAiAuditLog = this.proposals.appendAiAuditLog;
  listRecentAuditLogs = this.proposals.listRecentAuditLogs;
  listRecentAiRuns = this.proposals.listRecentAiRuns;
  readDocumentPiiMarks = this.proposals.readDocumentPiiMarks;
  listAllPendingRows = this.proposals.listAllPendingRows;
  updatePendingEvidence = this.proposals.updatePendingEvidence;
  insertPendingWithClusterCleanup = this.proposals.insertPendingWithClusterCleanup;
  removePendingsWithCascade = this.proposals.removePendingsWithCascade;
  promotePendingEndpoint = this.proposals.promotePendingEndpoint;
  /** P2 归并采纳原子化（单事务），store 层 / command-proposals 经此调用。 */
  applyClusterMergePending = this.proposals.applyClusterMergePending;
  insertSynonymCluster = this.proposals.insertSynonymCluster;
  listSynonymClusters = this.proposals.listSynonymClusters;
  deleteSynonymCluster = this.proposals.deleteSynonymCluster;
  insertPendingRelation = this.proposals.insertPendingRelation;
  listPendingRelations = this.proposals.listPendingRelations;
  getPendingRelation = this.proposals.getPendingRelation;
  deletePendingRelation = this.proposals.deletePendingRelation;
  updatePendingRelationEvidence = this.proposals.updatePendingRelationEvidence;
  upsertWikiDraft = this.proposals.upsertWikiDraft;
  getWikiDraftByConcept = this.proposals.getWikiDraftByConcept;
  getWikiDraft = this.proposals.getWikiDraft;
  deleteWikiDraft = this.proposals.deleteWikiDraft;
  insertAiRun = this.proposals.insertAiRun;
  getLatestCompletedRun = this.proposals.getLatestCompletedRun;
  updateAiRunStatus = this.proposals.updateAiRunStatus;
  /** v2.1 M19：清退超龄 Wiki 草稿（契约 06 §5.6）。 */
  purgeExpiredWikiDrafts = this.proposals.purgeExpiredWikiDrafts;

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
      // 契约 06 §5.3（v2.1 / ADR-097）：重建不再清空 wikilink 候选——SQLite 行与内存镜像
      // 全程保留、读侧持续可见；重发现完成后由 replacePendingAll 单事务差量原子替换。
      // llm_discovery 过期项由 store 层在投影重建后调用 pruneSupersededLlmPendings 剔除。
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
