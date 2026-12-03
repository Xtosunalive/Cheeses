import fs from "node:fs";
import path from "node:path";
import {
  type AutoCleanedRelation,
  type ConceptGroupBy,
  type ConceptStatusFilter,
  type ConceptWakeupResponse,
  type DecisionEntry,
  type GraphResponse,
  type ListConceptsResponse,
  type OntologyFile,
  type PendingConcept,
  type RelationType,
  type SearchQuery,
  type SearchResponse,
  type SyncLogEntry,
  normalizeTerm,
} from "@cheeses/shared";
import { createDefaultOntologyFile } from "./loader-truth.js";
import { graphProjection, listConceptsProjection } from "./read-model-projections.js";
import type {
  ReadModelMeta,
  ReadModelStore,
  RebuildFromDiskOptions,
  RebuildFromDiskResult,
  RuntimeConcept,
  RuntimeDocument,
  RuntimeRelation,
} from "./read-model.js";
import { SqliteIndexEngine } from "./sqlite-engine.js";
import { SCHEMA_META_KEYS, SYNC_LOGS_DEFAULT_LIMIT } from "./sqlite-schema.js";
import { searchReadModel, wakeupConcept } from "./sqlite-search.js";
import { loadDiskTruthSnapshot } from "./sqlite-truth-loader.js";

/**
 * 0.2 derived read model (ADR-003 / ADR-041, contract 06 §五):
 * - In-process Maps remain the hot read path; every mutation writes through to
 *   `.cheeses/index.sqlite` in one transaction.
 * - Startup self-heal lives in `sqlite-health`; runtime corrupt-row detection triggers
 *   `needs_rebuild="1"` and schedules one deduplicated full rebuild from disk truth.
 */
export class SqliteFtsReadModelStore implements ReadModelStore {
  readonly documentsById = new Map<string, RuntimeDocument>();
  readonly conceptsById = new Map<string, RuntimeConcept>();
  readonly pendingConcepts = new Map<string, PendingConcept>();
  readonly relationsById = new Map<string, RuntimeRelation>();
  readonly meta: ReadModelMeta;

  private readonly libraryRealDir: string;
  private readonly engine: SqliteIndexEngine;
  private ontology: OntologyFile = createDefaultOntologyFile();
  private decisions: DecisionEntry[] = [];
  private closed = false;
  private selfHealHandler: (() => Promise<void>) | null = null;
  private pendingSelfHeal: Promise<void> | null = null;

  constructor(libraryRealDir: string) {
    this.libraryRealDir = fs.realpathSync(libraryRealDir);
    this.meta = {
      libraryDirName: path.basename(this.libraryRealDir),
      currentOntologyVersion: 1,
      lastSyncedAt: null,
      lastScannedAt: null,
      loadError: null,
    };
    this.engine = SqliteIndexEngine.open(this.libraryRealDir, () => {
      this.scheduleSelfHeal();
    });
    this.meta.lastSyncedAt = this.engine.getMetaValue(SCHEMA_META_KEYS.lastSyncedAt);
  }

  /** Composition root injects serialized rebuild + discovery refresh so runtime self-heal runs through Command. */
  setSelfHealHandler(handler: () => Promise<void>): void {
    this.selfHealHandler = handler;
  }

  /** Whether runtime index reads have flagged corruption pending full rebuild (ADR-041). */
  isRebuildRequired(): boolean {
    return this.engine.isRebuildRequired();
  }

  /** Awaits any in-flight runtime self-heal rebuild (used by tests and graceful shutdown). */
  async waitForSelfHeal(): Promise<void> {
    if (this.pendingSelfHeal) {
      await this.pendingSelfHeal;
    }
  }

  private scheduleSelfHeal(): void {
    if (this.closed || this.pendingSelfHeal) {
      return;
    }
    const runHeal = async (): Promise<void> => {
      if (this.closed) {
        return;
      }
      if (this.selfHealHandler) {
        await this.selfHealHandler();
      } else {
        await this.rebuildFromDisk();
      }
    };
    this.pendingSelfHeal = Promise.resolve()
      .then(runHeal)
      .catch(() => undefined)
      .finally(() => {
        this.pendingSelfHeal = null;
      });
  }

  /** Releases the SQLite handle (used by tests; the server process owns it for its lifetime). */
  close(): void {
    this.closed = true;
    this.engine.close();
  }

  // --- Meta ---

  getMeta(): ReadModelMeta {
    return { ...this.meta };
  }
  getOntology(): OntologyFile {
    return this.ontology;
  }
  setOntology(ontology: OntologyFile): void {
    this.ontology = ontology;
    if (ontology.ontology_version > this.meta.currentOntologyVersion) {
      this.meta.currentOntologyVersion = ontology.ontology_version;
    }
  }
  getDecisions(): DecisionEntry[] {
    return [...this.decisions];
  }
  setDecisions(decisions: DecisionEntry[]): void {
    this.decisions = [...decisions];
  }
  setOntologyVersion(version: number): void {
    this.meta.currentOntologyVersion = version;
    this.ontology = { ...this.ontology, ontology_version: version };
    this.engine.setMetaValue(SCHEMA_META_KEYS.ontologyVersion, String(version));
  }
  setLastScannedAt(iso: string): void {
    this.meta.lastScannedAt = iso;
  }
  setLastSyncedAt(iso: string): void {
    this.meta.lastSyncedAt = iso;
    this.engine.setMetaValue(SCHEMA_META_KEYS.lastSyncedAt, iso);
  }
  setLoadError(message: string | null): void {
    this.meta.loadError = message;
  }
  appendSyncLog(entry: Omit<SyncLogEntry, "id">): SyncLogEntry {
    return this.engine.appendSyncLog(entry);
  }
  listRecentSyncLogs(limit: number = SYNC_LOGS_DEFAULT_LIMIT): SyncLogEntry[] {
    return this.engine.listRecentSyncLogs(limit);
  }

  // --- Rebuild from disk truth ---

  async rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult> {
    const previousConcepts = [...this.conceptsById.values()].map((rec) => ({
      id: rec.concept.id,
      note_path: rec.concept.note_path,
    }));

    this.documentsById.clear();
    this.conceptsById.clear();
    this.pendingConcepts.clear();
    this.relationsById.clear();
    this.decisions = [];
    this.meta.loadError = null;

    try {
      const snapshot = loadDiskTruthSnapshot(this.libraryRealDir);
      this.ontology = snapshot.ontology;
      this.decisions = snapshot.decisions;
      this.meta.currentOntologyVersion = snapshot.maxVersion;

      for (const rec of snapshot.concepts) {
        this.conceptsById.set(rec.concept.id, rec);
      }
      for (const runtimeDoc of snapshot.documents) {
        this.documentsById.set(runtimeDoc.document.id, runtimeDoc);
      }
      for (const rel of snapshot.activeRelations) {
        this.relationsById.set(rel.id, rel);
      }

      const currentConceptPaths = new Set(
        [...this.conceptsById.values()].map((rec) => rec.concept.note_path),
      );
      const autoRemovedConcepts = previousConcepts
        .filter(
          (prev) => !this.conceptsById.has(prev.id) && !currentConceptPaths.has(prev.note_path),
        )
        .map((prev) => prev.note_path)
        .sort((a, b) => a.localeCompare(b));

      let autoCleanedRelations: AutoCleanedRelation[] = [];
      if (snapshot.danglingRelations.length > 0) {
        if (options?.cleanDanglingRelations) {
          autoCleanedRelations = await options.cleanDanglingRelations(
            snapshot.danglingRelations.map((r) => r.id),
          );
        } else {
          autoCleanedRelations = snapshot.danglingRelations.map((r) => ({
            id: r.id,
            source_id: r.source_id,
            target_id: r.target_id,
            relation_type: r.relation_type,
            reason: "关联概念页已不存在，自动清理悬空关系",
          }));
        }
      }

      const syncedAtIso = new Date().toISOString();
      this.engine.clearAndMirror(
        this.documentsById.values(),
        this.conceptsById.values(),
        this.relationsById.values(),
        {
          ontologyVersion: String(this.meta.currentOntologyVersion),
          lastSyncedAt: syncedAtIso,
        },
      );
      this.meta.lastSyncedAt = syncedAtIso;

      return {
        concepts_count: this.conceptsById.size,
        relations_count: this.relationsById.size,
        documents_count: this.documentsById.size,
        auto_removed_concepts: autoRemovedConcepts,
        auto_cleaned_relations: autoCleanedRelations,
        ontology_version: this.meta.currentOntologyVersion,
        missing_document_ids: snapshot.missingDocumentIds,
        load_error: null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.meta.loadError = message;
      return {
        concepts_count: 0,
        relations_count: 0,
        documents_count: 0,
        auto_removed_concepts: [],
        auto_cleaned_relations: [],
        ontology_version: this.meta.currentOntologyVersion,
        missing_document_ids: [],
        load_error: message,
      };
    }
  }

  // --- Concepts ---

  getConceptById(id: string): RuntimeConcept | undefined {
    return this.conceptsById.get(id);
  }

  setRuntimeConcept(record: RuntimeConcept): void {
    this.engine.writeConcept(record);
    this.conceptsById.set(record.concept.id, record);
  }

  removeRuntimeConcept(id: string): void {
    this.engine.deleteConcept(id);
    this.conceptsById.delete(id);
  }

  listConcepts(filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    domain_id?: string;
    group_by?: ConceptGroupBy;
    q?: string;
  }): ListConceptsResponse {
    return listConceptsProjection(this, filter);
  }

  // --- Pending concepts ---

  getPendingConcept(pendingKey: string): PendingConcept | undefined {
    return this.pendingConcepts.get(pendingKey);
  }

  listPendingConcepts(): PendingConcept[] {
    return [...this.pendingConcepts.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  setPendingConcepts(items: readonly PendingConcept[]): void {
    this.engine.replacePendingAll(items);
    this.pendingConcepts.clear();
    for (const item of items) {
      this.pendingConcepts.set(item.pending_key, item);
    }
  }

  upsertPendingConcept(item: PendingConcept): void {
    this.engine.upsertPending(item);
    this.pendingConcepts.set(item.pending_key, item);
  }

  removePendingConcept(pendingKey: string): void {
    this.engine.deletePending(pendingKey);
    this.pendingConcepts.delete(pendingKey);
  }

  // --- Documents ---

  listDocuments(filter?: { drifted_only?: boolean; q?: string }): RuntimeDocument[] {
    const query = filter?.q ? normalizeTerm(filter.q) : "";
    const results: RuntimeDocument[] = [];
    for (const runtimeDoc of this.documentsById.values()) {
      if (filter?.drifted_only && runtimeDoc.document.status !== "drifted") {
        continue;
      }
      if (query) {
        const hay = normalizeTerm(
          `${runtimeDoc.document.title} ${runtimeDoc.document.relative_path}`,
        );
        if (!hay.includes(query)) {
          continue;
        }
      }
      results.push(runtimeDoc);
    }
    return results.sort((a, b) => a.document.relative_path.localeCompare(b.document.relative_path));
  }

  getDocumentById(id: string): RuntimeDocument | undefined {
    return this.documentsById.get(id);
  }

  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined {
    for (const doc of this.documentsById.values()) {
      if (doc.document.relative_path === relPath) {
        return doc;
      }
    }
    return undefined;
  }

  setRuntimeDocument(doc: RuntimeDocument): void {
    this.engine.writeDocument(doc);
    this.documentsById.set(doc.document.id, doc);
  }

  removeRuntimeDocument(id: string): void {
    this.engine.deleteDocument(id);
    this.documentsById.delete(id);
  }

  // --- Relations ---

  listRelations(): RuntimeRelation[] {
    return [...this.relationsById.values()];
  }

  getRelationById(id: string): RuntimeRelation | undefined {
    return this.relationsById.get(id);
  }

  getRelationsForConcept(conceptId: string): RuntimeRelation[] {
    const out: RuntimeRelation[] = [];
    for (const rel of this.relationsById.values()) {
      if (rel.source_id === conceptId || rel.target_id === conceptId) {
        out.push(rel);
      }
    }
    return out;
  }

  setRuntimeRelation(rel: RuntimeRelation): void {
    this.engine.writeRelation(rel);
    this.relationsById.set(rel.id, rel);
  }

  removeRuntimeRelation(id: string): void {
    this.engine.deleteRelation(id);
    this.relationsById.delete(id);
  }

  getGraph(options?: { center_id?: string; relation_type?: RelationType }): GraphResponse {
    return graphProjection(this, options);
  }

  // --- Search & wakeup (FTS5) ---

  search(query: SearchQuery): SearchResponse {
    return searchReadModel(this, this.engine, query);
  }

  wakeup(conceptId: string): ConceptWakeupResponse {
    return wakeupConcept(this, this.engine, conceptId);
  }
}
