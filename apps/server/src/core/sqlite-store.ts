import fs from "node:fs";
import path from "node:path";
import {
  type AiAuditLog,
  type AiRun,
  type ConceptGroupBy,
  type ConceptStatusFilter,
  type ConceptWakeupResponse,
  type DecisionEntry,
  type GraphResponse,
  type ListConceptsResponse,
  type NewAiAuditLog,
  type OntologyFile,
  type PendingConcept,
  type SearchQuery,
  type SearchResponse,
  type SyncLogEntry,
  normalizeTerm,
} from "@cheeses/shared";
import { createDefaultOntologyFile } from "./loader-truth.js";
import { graphProjection, listConceptsProjection } from "./read-model-projections.js";
import type {
  ProjectionEnricher,
  ReadModelMeta,
  ReadModelStore,
  RebuildFromDiskOptions,
  RebuildFromDiskResult,
  RuntimeConcept,
  RuntimeDocument,
  RuntimeRelation,
} from "./read-model.js";
import { SqliteIndexEngine } from "./sqlite-engine.js";
import { runRebuildFromDisk } from "./sqlite-rebuild.js";
import { SCHEMA_META_KEYS, SYNC_LOGS_DEFAULT_LIMIT } from "./sqlite-schema.js";
import { searchReadModel, wakeupConcept } from "./sqlite-search.js";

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
  private projectionEnricher: ProjectionEnricher | null = null;
  private snippetSanitizer: ((text: string) => string) | null = null;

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

  setProjectionEnricher(enricher: ProjectionEnricher | null): void {
    this.projectionEnricher = enricher;
  }

  setSnippetSanitizer(sanitizer: ((text: string) => string) | null): void {
    this.snippetSanitizer = sanitizer;
  }

  private enrichDocument(doc: RuntimeDocument): RuntimeDocument {
    if (!this.projectionEnricher) {
      return doc;
    }
    const existing = this.documentsById.get(doc.document.id);
    const enrichment = this.projectionEnricher({
      document: doc.document,
      contentMarkdown: doc.content_markdown,
      previousPiiTagged: doc.pii_tagged ?? existing?.pii_tagged,
      previousPiiHitSummary: doc.pii_hit_summary ?? existing?.pii_hit_summary,
    });
    return {
      ...doc,
      ...(enrichment.resolved_domain_ids !== undefined
        ? { resolved_domain_ids: [...enrichment.resolved_domain_ids] }
        : {}),
      ...(enrichment.ai_accessible_all !== undefined
        ? { ai_accessible_all: enrichment.ai_accessible_all }
        : {}),
      ...(enrichment.source_tags !== undefined ? { source_tags: [...enrichment.source_tags] } : {}),
      ...(enrichment.pii_tagged !== undefined ? { pii_tagged: enrichment.pii_tagged } : {}),
      ...(enrichment.pii_hit_summary !== undefined
        ? { pii_hit_summary: enrichment.pii_hit_summary }
        : {}),
    };
  }

  private enrichConcept(record: RuntimeConcept): RuntimeConcept {
    if (!this.projectionEnricher) {
      return record;
    }
    const enrichment = this.projectionEnricher({ concept: record.concept });
    return {
      ...record,
      ...(enrichment.ai_accessible_all !== undefined
        ? { ai_accessible_all: enrichment.ai_accessible_all }
        : {}),
    };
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

  /** 追加 AI/PII/MCP 审计流水（按保留天数抽样触发过期清理，契约 06 §5.3）。 */
  appendAiAuditLog(entry: NewAiAuditLog, retentionDays?: number): AiAuditLog {
    return this.engine.appendAiAuditLog(entry, retentionDays);
  }
  /** 最近 AI/PII/MCP 审计流水（created_at DESC），统一「运行与审计流水」查询用。 */
  listRecentAuditLogs(limit: number): AiAuditLog[] {
    return this.engine.listRecentAuditLogs(limit);
  }
  /** 审计过期清理（启动时 / 修改保留天数时调用）；返回删除行数。 */
  pruneExpiredAuditLogs(retentionDays: number): number {
    return this.engine.pruneExpiredAuditLogs(retentionDays);
  }

  /** 最近 AI 运行记录（started_at DESC），`GET /api/ai/status` last_run 数据源。 */
  listRecentAiRuns(limit: number): AiRun[] {
    return this.engine.listRecentAiRuns(limit);
  }
  getLatestAiRun(): AiRun | null {
    return this.engine.listRecentAiRuns(1)[0] ?? null;
  }

  // --- Rebuild from disk truth (核心编排见 sqlite-rebuild.ts) ---

  async rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult> {
    return runRebuildFromDisk(
      {
        libraryRealDir: this.libraryRealDir,
        engine: this.engine,
        documentsById: this.documentsById,
        conceptsById: this.conceptsById,
        pendingConcepts: this.pendingConcepts,
        relationsById: this.relationsById,
        meta: this.meta,
        setSnapshotState: (ontology, decisions) => {
          this.ontology = ontology;
          this.decisions = decisions;
        },
        enrichDocument: (doc) => this.enrichDocument(doc),
        enrichConcept: (rec) => this.enrichConcept(rec),
      },
      options,
    );
  }

  // --- Concepts ---

  getConceptById(id: string): RuntimeConcept | undefined {
    return this.conceptsById.get(id);
  }

  setRuntimeConcept(record: RuntimeConcept): void {
    const enriched = this.enrichConcept(record);
    this.engine.writeConcept(enriched);
    this.conceptsById.set(enriched.concept.id, enriched);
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
    const enriched = this.enrichDocument(doc);
    this.engine.writeDocument(enriched);
    this.documentsById.set(enriched.document.id, enriched);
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

  getGraph(options?: { center_id?: string; relation_type?: string }): GraphResponse {
    return graphProjection(this, options);
  }

  // --- Search & wakeup (FTS5) ---

  search(query: SearchQuery): SearchResponse {
    return searchReadModel(this, this.engine, query, this.snippetSanitizer ?? undefined);
  }

  wakeup(conceptId: string): ConceptWakeupResponse {
    return wakeupConcept(this, this.engine, conceptId);
  }
}
