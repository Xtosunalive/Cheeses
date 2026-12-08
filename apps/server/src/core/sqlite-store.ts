import fs from "node:fs";
import path from "node:path";
import {
  type AccessPolicy,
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
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import { withEffectiveAccessPolicy } from "./policy-migration.js";
import {
  enrichConcept,
  enrichDocument,
  refreshDocumentsForEvidenceChange,
} from "./projection-enrich.js";
import {
  graphProjection,
  listConceptsProjection,
  listPendingConceptsProjection,
} from "./read-model-projections.js";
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
import { loadReadOnlySnapshotIntoHost, runRebuildFromDisk } from "./sqlite-rebuild.js";
import { SCHEMA_META_KEYS, SYNC_LOGS_DEFAULT_LIMIT } from "./sqlite-schema.js";
import { searchReadModel, wakeupConcept } from "./sqlite-search.js";
import { SqliteProposalStoreBase } from "./sqlite-store-proposals.js";

/**
 * 0.2 derived read model (ADR-003 / ADR-041, contract 06 §五): in-process Maps are the hot
 * read path; every mutation writes through to `.cheeses/index.sqlite` in one transaction.
 * 自愈见 `sqlite-health`；M9 AI 提案原语由 `SqliteProposalStoreBase` 基类组合提供。
 */
export class SqliteFtsReadModelStore extends SqliteProposalStoreBase implements ReadModelStore {
  readonly documentsById = new Map<string, RuntimeDocument>();
  readonly conceptsById = new Map<string, RuntimeConcept>();
  readonly pendingConcepts = new Map<string, PendingConcept>();
  readonly relationsById = new Map<string, RuntimeRelation>();
  readonly meta: ReadModelMeta;

  private readonly libraryRealDir: string;
  protected readonly engine: SqliteIndexEngine;
  private ontology: OntologyFile = createDefaultOntologyFile();
  /** v1.3（ADR-073）：当前生效态 access_policy 是否来自旧库内存保守派生（尚未写盘固化）。 */
  private accessPolicyMigratedFromLegacy = false;
  private decisions: DecisionEntry[] = [];
  private closed = false;
  private selfHealHandler: (() => Promise<void>) | null = null;
  private pendingSelfHeal: Promise<void> | null = null;
  private projectionEnricher: ProjectionEnricher | null = null;
  private snippetSanitizer: ((text: string) => string) | null = null;
  private conceptUpdatedAtResolver: ((conceptId: string) => string | undefined) | null = null;
  readonly getDefaultOwnerUserId?: () => string | null;

  constructor(
    libraryRealDir: string,
    options?: { readonly getDefaultOwnerUserId?: () => string | null },
  ) {
    super();
    this.getDefaultOwnerUserId = options?.getDefaultOwnerUserId;
    this.libraryRealDir = fs.realpathSync(libraryRealDir);
    this.meta = {
      libraryDirName: path.basename(this.libraryRealDir),
      currentOntologyVersion: 1,
      lastSyncedAt: null,
      lastScannedAt: null,
      loadError: null,
    };
    this.engine = SqliteIndexEngine.open(this.libraryRealDir, () => this.scheduleSelfHeal());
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
  // v3.0 M24（契约 06 §一.2）：概念 updated_at 时间源（组合根注入；未注入即不产时间）
  setConceptUpdatedAtResolver(resolver: ((conceptId: string) => string | undefined) | null): void {
    this.conceptUpdatedAtResolver = resolver;
  }
  /** ProjectionSource 钩子：listConceptsProjection 取卡片 `updated_at`（未注入返回 undefined）。 */
  conceptUpdatedAtOf(conceptId: string): string | undefined {
    return this.conceptUpdatedAtResolver?.(conceptId);
  }
  async waitForSelfHeal(): Promise<void> {
    if (this.pendingSelfHeal) await this.pendingSelfHeal;
  }
  isRebuildRequired(): boolean {
    return this.engine.isRebuildRequired();
  }
  private scheduleSelfHeal(): void {
    if (this.closed || this.pendingSelfHeal) return;
    this.pendingSelfHeal = Promise.resolve()
      .then(async () => {
        if (!this.closed) await (this.selfHealHandler?.() ?? this.rebuildFromDisk());
      })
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
  /** 装载本体并统一派生 v1.3 生效态（ADR-073）：旧库缺 access_policy 仅内存补齐（零写盘）。 */
  setOntology(ontology: OntologyFile): void {
    const effective = withEffectiveAccessPolicy(ontology);
    this.ontology = effective.ontology;
    this.accessPolicyMigratedFromLegacy = effective.migrated_from_legacy;
    if (effective.ontology.ontology_version > this.meta.currentOntologyVersion) {
      this.meta.currentOntologyVersion = effective.ontology.ontology_version;
    }
  }
  getAccessPolicyState(): {
    readonly access_policy: AccessPolicy;
    readonly migrated_from_legacy: boolean;
  } {
    return {
      access_policy: this.ontology.access_policy ?? createDefaultOntologyFile().access_policy!,
      migrated_from_legacy: this.accessPolicyMigratedFromLegacy,
    };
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
  appendAiAuditLog(entry: NewAiAuditLog, retentionDays?: number): AiAuditLog {
    return this.engine.appendAiAuditLog(entry, retentionDays);
  }
  listRecentAuditLogs(limit: number, correlationId?: string): AiAuditLog[] {
    return this.engine.listRecentAuditLogs(limit, correlationId);
  }
  pruneExpiredAuditLogs(retentionDays: number): number {
    return this.engine.pruneExpiredAuditLogs(retentionDays);
  }
  /** v2.1 M19（契约 06 §5.6）：清退超龄 Wiki 草稿，返回删除行数。 */
  purgeExpiredWikiDrafts(ttlDays: number): number {
    return this.engine.purgeExpiredWikiDrafts(ttlDays);
  }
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
        // 统一经 setOntology 装载（v1.3 旧库内存派生 access_policy + migrated 标记随装载置位）
        setSnapshotState: (ontology, decisions) => {
          this.setOntology(ontology);
          this.decisions = decisions;
        },
        enrichDocument: (doc) => enrichDocument(doc, this.projectionEnricher, this.documentsById),
        enrichConcept: (rec) => enrichConcept(rec, this.projectionEnricher),
      },
      options,
    );
  }

  /** 纯只读磁盘快照刷新内存镜像（零真身写、零 SQLite 重写，供 stdio 只读消费进程使用）。 */
  loadReadOnlySnapshotFromDisk(): { load_error: string | null } {
    return loadReadOnlySnapshotIntoHost({
      libraryRealDir: this.libraryRealDir,
      engine: this.engine,
      documentsById: this.documentsById,
      conceptsById: this.conceptsById,
      pendingConcepts: this.pendingConcepts,
      relationsById: this.relationsById,
      meta: this.meta,
      // 统一经 setOntology 装载（与 rebuild 同一派生口径，stdio 长连接保鲜零漂移）
      setSnapshotState: (ontology, decisions) => {
        this.setOntology(ontology);
        this.decisions = decisions;
      },
      enrichDocument: (doc) => enrichDocument(doc, this.projectionEnricher, this.documentsById),
      enrichConcept: (rec) => enrichConcept(rec, this.projectionEnricher),
    });
  }

  // --- Concepts ---

  getConceptById(id: string): RuntimeConcept | undefined {
    return this.conceptsById.get(id);
  }

  setRuntimeConcept(record: RuntimeConcept): void {
    const previous = this.conceptsById.get(record.concept.id);
    const enriched = enrichConcept(record, this.projectionEnricher);
    this.engine.writeConcept(enriched);
    this.conceptsById.set(enriched.concept.id, enriched);
    // concept_ref 通道投影保鲜：概念确认/改域/证据变更后即时重算证据文档域归属（#55 回归）
    refreshDocumentsForEvidenceChange(
      this.documentsById,
      this.projectionEnricher,
      previous?.concept.evidence,
      enriched.concept.evidence,
      (doc) => this.engine.writeDocument(doc),
    );
  }

  removeRuntimeConcept(id: string): void {
    const previous = this.conceptsById.get(id);
    this.engine.deleteConcept(id);
    this.conceptsById.delete(id);
    if (!previous) return;
    refreshDocumentsForEvidenceChange(
      this.documentsById,
      this.projectionEnricher,
      previous.concept.evidence,
      [],
      (doc) => this.engine.writeDocument(doc),
    );
  }

  listConcepts(filter?: Parameters<typeof listConceptsProjection>[1]): ListConceptsResponse {
    return listConceptsProjection(this, filter);
  }

  getPendingConcept(pendingKey: string): PendingConcept | undefined {
    return this.pendingConcepts.get(pendingKey);
  }

  listPendingConcepts(actor?: ActorFilter): PendingConcept[] {
    return listPendingConceptsProjection(this, actor);
  }

  private withDerivedPendingOwner(item: PendingConcept): PendingConcept {
    if (item.owner_user_id !== undefined) return item;
    const docId = item.evidence[0]?.document_id;
    const owner = docId ? (this.documentsById.get(docId)?.document.author_user_id ?? null) : null;
    return { ...item, owner_user_id: owner };
  }

  setPendingConcepts(items: readonly PendingConcept[]): void {
    this.engine.replacePendingAll(items.map((item) => this.withDerivedPendingOwner(item)));
    this.pendingConcepts.clear();
    for (const pending of this.engine.listAllPendingRows()) {
      this.pendingConcepts.set(pending.pending_key, pending);
    }
  }

  upsertPendingConcept(item: PendingConcept): void {
    const resolved = this.withDerivedPendingOwner(item);
    this.engine.upsertPending(resolved);
    this.pendingConcepts.set(resolved.pending_key, resolved);
  }

  removePendingConcept(pendingKey: string): void {
    this.engine.deletePending(pendingKey);
    this.pendingConcepts.delete(pendingKey);
  }

  listDocuments(filter?: {
    drifted_only?: boolean;
    q?: string;
    actor?: ActorFilter;
  }): RuntimeDocument[] {
    const query = filter?.q ? normalizeTerm(filter.q) : "";
    const results: RuntimeDocument[] = [];
    for (const runtimeDoc of this.documentsById.values()) {
      if (!canActorSeeAuthor(filter?.actor, runtimeDoc.document.author_user_id)) continue;
      if (filter?.drifted_only && runtimeDoc.document.status !== "drifted") continue;
      const hay = normalizeTerm(
        `${runtimeDoc.document.title} ${runtimeDoc.document.relative_path}`,
      );
      if (query && !hay.includes(query)) continue;
      results.push(runtimeDoc);
    }
    return results.sort((a, b) => a.document.relative_path.localeCompare(b.document.relative_path));
  }

  getDocumentById(id: string): RuntimeDocument | undefined {
    return this.documentsById.get(id);
  }

  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined {
    for (const doc of this.documentsById.values()) {
      if (doc.document.relative_path === relPath) return doc;
    }
    return undefined;
  }

  setRuntimeDocument(doc: RuntimeDocument): void {
    const enriched = enrichDocument(doc, this.projectionEnricher, this.documentsById);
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
    return [...this.relationsById.values()].filter(
      (rel) => rel.source_id === conceptId || rel.target_id === conceptId,
    );
  }
  setRuntimeRelation(rel: RuntimeRelation): void {
    this.engine.writeRelation(rel);
    this.relationsById.set(rel.id, rel);
  }
  removeRuntimeRelation(id: string): void {
    this.engine.deleteRelation(id);
    this.relationsById.delete(id);
  }

  getGraph(options?: Parameters<typeof graphProjection>[1]): GraphResponse {
    return graphProjection(this, options);
  }

  // --- Search & wakeup (FTS5) ---

  search(query: SearchQuery, actor?: ActorFilter): SearchResponse {
    return searchReadModel(this, this.engine, query, this.snippetSanitizer ?? undefined, actor);
  }

  wakeup(conceptId: string, actor?: ActorFilter): ConceptWakeupResponse {
    return wakeupConcept(this, this.engine, conceptId, actor);
  }
}
