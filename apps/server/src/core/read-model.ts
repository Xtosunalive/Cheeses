import type {
  AutoCleanedRelation,
  Concept,
  ConceptGroupBy,
  ConceptStatusFilter,
  ConceptWakeupResponse,
  DecisionEntry,
  FormatError,
  GraphResponse,
  ListConceptsResponse,
  OntologyFile,
  PendingConcept,
  RebuildIndexResponse,
  Relation,
  RelationType,
  SearchQuery,
  SearchResponse,
  SourceDocument,
  SyncLogEntry,
  WikilinkOccurrence,
} from "@cheeses/shared";

export interface RuntimeDocument {
  readonly document: SourceDocument;
  readonly content_markdown?: string;
  readonly wikilinks: WikilinkOccurrence[];
}

export interface RuntimeConcept {
  readonly concept: Concept;
  readonly file_sha256: string;
  readonly free_body_markdown: string;
  readonly format_error?: FormatError;
  readonly has_key_points_heading: boolean;
}

export type RuntimeRelation = Relation;

export interface ReadModelMeta {
  libraryDirName: string;
  currentOntologyVersion: number;
  /** 最后一次同步（校准/监听同步/重建镜像）完成时间；system/status 的 `last_synced_at` 真身。 */
  lastSyncedAt: string | null;
  /** 内部扫盘时间戳（保留供 domains 内部使用；对外接口一律改用 lastSyncedAt）。 */
  lastScannedAt: string | null;
  loadError: string | null;
}

export interface RebuildFromDiskOptions {
  /**
   * Optional callback invoked via Command when dangling relations are detected on disk,
   * ensuring all truth writes strictly go through Command (Iron Rule 1).
   */
  cleanDanglingRelations?: (danglingIds: readonly string[]) => Promise<AutoCleanedRelation[]>;
}

export interface RebuildFromDiskResult extends RebuildIndexResponse {
  readonly missing_document_ids: string[];
  readonly load_error: string | null;
}

/**
 * Swappable ReadModelStore boundary (ADR-003 / contract 06 §五).
 * 0.2 swaps the 0.1 pure in-memory store for `SqliteFtsReadModelStore`
 * with zero changes to domain services or HTTP routes.
 *
 * M4 additions: `search` (⌘K aggregate search) and `wakeup` (FTS5 reverse wakeup,
 * AC-R4-05) are read-only queries served from the derived SQLite/FTS5 index.
 */
export interface ReadModelStore {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly relationsById: Map<string, RuntimeRelation>;
  readonly meta: ReadModelMeta;

  rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult>;

  getMeta(): ReadModelMeta;
  getOntology(): OntologyFile;
  setOntology(ontology: OntologyFile): void;
  getDecisions(): DecisionEntry[];
  setDecisions(decisions: DecisionEntry[]): void;

  setOntologyVersion(version: number): void;
  setLastScannedAt(iso: string): void;
  /** M5：同步胶囊语义的「最后同步时间」落库（schema_meta.last_synced_at）+ 内存镜像。 */
  setLastSyncedAt(iso: string): void;
  setLoadError(message: string | null): void;

  /**
   * M5 同步流水（契约 06 §五.7 sync_logs）：追加一条同步记录（自动修剪只保留最新
   * 200 条），返回含自增 id 的完整流水条目。
   */
  appendSyncLog(entry: Omit<SyncLogEntry, "id">): SyncLogEntry;
  /** 按 started_at DESC 返回最近同步流水（默认 20 条）。 */
  listRecentSyncLogs(limit?: number): SyncLogEntry[];

  listConcepts(filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    domain_id?: string;
    group_by?: ConceptGroupBy;
    q?: string;
  }): ListConceptsResponse;
  getConceptById(id: string): RuntimeConcept | undefined;
  setRuntimeConcept(record: RuntimeConcept): void;
  removeRuntimeConcept(id: string): void;

  getPendingConcept(pendingKey: string): PendingConcept | undefined;
  listPendingConcepts(): PendingConcept[];
  setPendingConcepts(items: readonly PendingConcept[]): void;
  upsertPendingConcept(item: PendingConcept): void;
  removePendingConcept(pendingKey: string): void;

  listDocuments(filter?: { drifted_only?: boolean; q?: string }): RuntimeDocument[];
  getDocumentById(id: string): RuntimeDocument | undefined;
  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined;
  setRuntimeDocument(doc: RuntimeDocument): void;
  removeRuntimeDocument(id: string): void;

  listRelations(): RuntimeRelation[];
  getRelationById(id: string): RuntimeRelation | undefined;
  getRelationsForConcept(conceptId: string): RuntimeRelation[];
  setRuntimeRelation(rel: RuntimeRelation): void;
  removeRuntimeRelation(id: string): void;

  getGraph(options?: { center_id?: string; relation_type?: RelationType }): GraphResponse;

  /** ⌘K aggregate search over concepts, aliases, key points, free properties, and document bodies. */
  search(query: SearchQuery): SearchResponse;

  /** FTS5 reverse wakeup: historical unlinked document fragments matching a concept (AC-R4-05). */
  wakeup(conceptId: string): ConceptWakeupResponse;
}
