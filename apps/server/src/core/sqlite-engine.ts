import fs from "node:fs";
import path from "node:path";
import type { PendingConcept } from "@cheeses/shared";
import Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";
import { segmentTextForFts } from "./sqlite-fts.js";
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
  SCHEMA_DDL_STATEMENTS,
  SCHEMA_META_KEYS,
  SCHEMA_VERSION,
  conceptDomainsTable,
  conceptEvidenceTable,
  conceptPropertiesTable,
  conceptsTable,
  documentsTable,
  relationsTable,
  schemaMeta,
} from "./sqlite-schema.js";

const INDEX_DIR_NAME = ".cheeses";
const INDEX_FILE_NAME = "index.sqlite";

/**
 * Physical `.cheeses/index.sqlite` access layer (contract 06 §五):
 * - Opens the WAL + foreign_keys connection and self-heals at startup (AC-R6-01):
 *   `PRAGMA quick_check` + `schema_meta.schema_version` decide whether the existing file
 *   survives; a missing/corrupt/version-mismatched file (including -wal/-shm) is discarded
 *   and recreated empty — the truth re-fill happens via `rebuildFromDisk`.
 * - Every write-through primitive is transaction-wrapped (nested calls become savepoints).
 */
export class SqliteIndexEngine {
  private readonly db: Database.Database;
  private readonly ddb: BetterSQLite3Database;

  private constructor(db: Database.Database) {
    this.db = db;
    this.ddb = drizzle(db);
  }

  static open(libraryRealDir: string): SqliteIndexEngine {
    const indexDir = path.join(libraryRealDir, INDEX_DIR_NAME);
    const indexPath = path.join(indexDir, INDEX_FILE_NAME);
    fs.mkdirSync(indexDir, { recursive: true });
    if (fs.existsSync(indexPath) && !SqliteIndexEngine.existingIndexIsHealthy(indexPath)) {
      for (const suffix of ["", "-wal", "-shm"]) {
        fs.rmSync(`${indexPath}${suffix}`, { force: true });
      }
    }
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
    return new SqliteIndexEngine(db);
  }

  private static existingIndexIsHealthy(indexPath: string): boolean {
    let probe: Database.Database | undefined;
    try {
      probe = new Database(indexPath, { readonly: true });
      const quickCheck = probe.pragma("quick_check", { simple: true }) as unknown;
      if (quickCheck !== "ok") {
        return false;
      }
      const row = probe
        .prepare("SELECT value FROM schema_meta WHERE key = ?")
        .get(SCHEMA_META_KEYS.schemaVersion) as { value: string } | undefined;
      return row?.value === SCHEMA_VERSION;
    } catch {
      return false;
    } finally {
      probe?.close();
    }
  }

  close(): void {
    this.db.close();
  }

  /** FTS5 recall for concepts: ranked concept ids matching the (already segmented) expression. */
  matchConceptIds(matchExpr: string, limit: number): string[] {
    const rows = this.db
      .prepare(
        "SELECT concept_id FROM fts_concepts WHERE fts_concepts MATCH ? ORDER BY rank LIMIT ?",
      )
      .all(matchExpr, limit) as Array<{ concept_id: string }>;
    return rows.map((row) => row.concept_id);
  }

  /** FTS5 recall for documents: ranked rows matching the (already segmented) expression. */
  matchDocuments(
    matchExpr: string,
    limit: number,
  ): Array<{
    document_id: string;
    source_root: string;
    relative_path: string;
    title: string;
  }> {
    return this.db
      .prepare(
        "SELECT document_id, source_root, relative_path, title FROM fts_documents WHERE fts_documents MATCH ? ORDER BY rank LIMIT ?",
      )
      .all(matchExpr, limit) as Array<{
      document_id: string;
      source_root: string;
      relative_path: string;
      title: string;
    }>;
  }

  setMetaValue(key: string, value: string): void {
    this.ddb
      .insert(schemaMeta)
      .values({ key, value })
      .onConflictDoUpdate({ target: schemaMeta.key, set: { value } })
      .run();
  }

  /** Runs fn inside an atomic transaction (nested calls become savepoints). */
  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // --- Write-through primitives ---

  writeDocument(doc: RuntimeDocument): void {
    const row = documentRowValues(doc);
    this.tx(() => {
      this.ddb.delete(documentsTable).where(eq(documentsTable.id, row.id)).run();
      // 唯一键是 (source_root, relative_path)：M5 多外部源下同相对路径互不覆盖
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
      // 契约默认不变量：仅 mounted 且未被黑名单排除的文档进入 FTS 正文索引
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
   * Full rebuild: wipes every table (including both FTS5 virtual tables) and re-inserts
   * the complete snapshot in ONE transaction, then refreshes schema_meta in the same tx.
   */
  clearAndMirror(
    documents: Iterable<RuntimeDocument>,
    concepts: Iterable<RuntimeConcept>,
    relations: Iterable<RuntimeRelation>,
    meta?: { readonly ontologyVersion: string; readonly lastSyncedAt: string },
  ): void {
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
    });
  }
}
