import fs from "node:fs";
import path from "node:path";
import {
  type AutoCleanedRelation,
  type ConceptStatusFilter,
  type ConceptWakeupResponse,
  type DecisionEntry,
  type GraphResponse,
  type ListConceptsResponse,
  type OntologyFile,
  type PendingConcept,
  type Relation,
  type RelationType,
  type SearchQuery,
  type SearchResponse,
  normalizeTerm,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { loadAllConcepts } from "./loader-concepts.js";
import {
  createDefaultOntologyFile,
  loadDecisionsFile,
  loadOntologyFile,
  loadRelationsFile,
  loadSourcesFile,
  sha256Hex,
} from "./loader-truth.js";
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
import { SCHEMA_META_KEYS } from "./sqlite-schema.js";
import { searchReadModel, wakeupConcept } from "./sqlite-search.js";

/**
 * 0.2 derived read model (ADR-003 swap-in, contract 06 §五):
 * - The four in-process Maps stay the hot read path (domains stay zero-aware); every
 *   mutating method writes through to `.cheeses/index.sqlite` in the same call.
 * - Startup self-heal lives in `SqliteIndexEngine.open`; the truth re-fill runs through
 *   the existing `initializeOnBoot` → `rebuildFromDisk` flow with zero behavior change.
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

  constructor(libraryRealDir: string) {
    this.libraryRealDir = fs.realpathSync(libraryRealDir);
    this.meta = {
      libraryDirName: path.basename(this.libraryRealDir),
      currentOntologyVersion: 1,
      lastScannedAt: null,
      loadError: null,
    };
    this.engine = SqliteIndexEngine.open(this.libraryRealDir);
  }

  /** Releases the SQLite handle (used by tests; the server process owns it for its lifetime). */
  close(): void {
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
    this.engine.setMetaValue(SCHEMA_META_KEYS.lastSyncedAt, iso);
  }

  setLoadError(message: string | null): void {
    this.meta.loadError = message;
  }

  // --- Rebuild from disk truth ---

  /**
   * Clears all in-memory projections and rebuilds completely from disk truth files.
   * - Self-heals `ontology_version` to `max(ontology.yaml, relations.yaml, concepts/*.md)`.
   * - Detects dangling relations pointing to deleted concepts and delegates atomic cleanup
   *   via `options.cleanDanglingRelations` (Command).
   * - Records `meta.loadError` on unreadable disk / broken truth YAML (anti-fake-zero).
   * - Mirrors the full snapshot into `.cheeses/index.sqlite` in one transaction.
   */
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

    const missingDocumentIds: string[] = [];

    try {
      const rootStat = fs.statSync(this.libraryRealDir);
      if (!rootStat.isDirectory()) {
        throw new Error("知识库根目录不可用或不是目录。");
      }

      const { file: ontologyFile } = loadOntologyFile(this.libraryRealDir);
      const { file: relationsFile } = loadRelationsFile(this.libraryRealDir);
      const { file: sourcesFile } = loadSourcesFile(this.libraryRealDir);
      const { file: decisionsFile } = loadDecisionsFile(this.libraryRealDir);
      const loadedConcepts = loadAllConcepts(this.libraryRealDir);

      this.ontology = ontologyFile;
      this.decisions = decisionsFile.decisions;

      // Self-heal ontology_version to max across ontology.yaml, relations.yaml, and all valid concept pages
      let maxVersion = Math.max(ontologyFile.ontology_version, relationsFile.ontology_version);
      for (const rec of loadedConcepts) {
        this.conceptsById.set(rec.concept.id, rec);
        if (rec.concept.format_status === "valid" && rec.concept.ontology_version > maxVersion) {
          maxVersion = rec.concept.ontology_version;
        }
      }
      this.meta.currentOntologyVersion = maxVersion;
      this.ontology = { ...ontologyFile, ontology_version: maxVersion };

      const currentConceptPaths = new Set(
        [...this.conceptsById.values()].map((rec) => rec.concept.note_path),
      );
      const autoRemovedConcepts = previousConcepts
        .filter(
          (prev) => !this.conceptsById.has(prev.id) && !currentConceptPaths.has(prev.note_path),
        )
        .map((prev) => prev.note_path)
        .sort((a, b) => a.localeCompare(b));

      // Load active documents and compute synced/drifted status against current disk bytes
      for (const entry of sourcesFile.documents) {
        const absPath = assertPathInSandbox(this.libraryRealDir, entry.relative_path);
        if (!fs.existsSync(absPath)) {
          missingDocumentIds.push(entry.id);
          continue;
        }
        const raw = fs.readFileSync(absPath, "utf8");
        const contentHash = sha256Hex(raw);
        const status = contentHash === entry.acknowledged_hash ? "synced" : "drifted";
        this.documentsById.set(entry.id, {
          document: { ...entry, content_hash: contentHash, status },
          content_markdown: raw,
          wikilinks: [],
        });
      }

      // Load relations and detect any dangling edges (endpoint concept deleted in Obsidian)
      const danglingRelations: Relation[] = [];
      for (const rel of relationsFile.relations) {
        const hasSource = this.conceptsById.has(rel.source_id);
        const hasTarget = this.conceptsById.has(rel.target_id);
        if (!hasSource || !hasTarget) {
          danglingRelations.push(rel);
        } else {
          this.relationsById.set(rel.id, rel);
        }
      }

      let autoCleanedRelations: AutoCleanedRelation[] = [];
      if (danglingRelations.length > 0) {
        if (options?.cleanDanglingRelations) {
          autoCleanedRelations = await options.cleanDanglingRelations(
            danglingRelations.map((r) => r.id),
          );
        } else {
          autoCleanedRelations = danglingRelations.map((r) => ({
            id: r.id,
            source_id: r.source_id,
            target_id: r.target_id,
            relation_type: r.relation_type,
            reason: "关联概念页已不存在，自动清理悬空关系",
          }));
        }
      }

      this.engine.clearAndMirror(
        this.documentsById.values(),
        this.conceptsById.values(),
        this.relationsById.values(),
        {
          ontologyVersion: String(this.meta.currentOntologyVersion),
          lastSyncedAt: new Date().toISOString(),
        },
      );

      return {
        concepts_count: this.conceptsById.size,
        relations_count: this.relationsById.size,
        documents_count: this.documentsById.size,
        auto_removed_concepts: autoRemovedConcepts,
        auto_cleaned_relations: autoCleanedRelations,
        ontology_version: this.meta.currentOntologyVersion,
        missing_document_ids: missingDocumentIds,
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
