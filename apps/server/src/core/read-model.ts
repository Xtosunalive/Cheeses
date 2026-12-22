import type {
  AccessPolicy,
  AiAuditLog,
  AiRun,
  AiRunStatus,
  AutoCleanedRelation,
  Concept,
  ConceptGroupBy,
  ConceptStatusFilter,
  ConceptWakeupResponse,
  DecisionEntry,
  DiscoveryJobDocError,
  Evidence,
  FormatError,
  GraphResponse,
  ListConceptsResponse,
  NewAiAuditLog,
  OntologyFile,
  PendingConcept,
  PendingRelation,
  RebuildIndexResponse,
  Relation,
  SearchQuery,
  SearchResponse,
  SourceDocument,
  SyncLogEntry,
  SynonymCluster,
  WikiDraft,
  WikilinkOccurrence,
} from "@cheeses/shared";
import type { ActorFilter } from "./member-source-dirs.js";
import type { NewAiRunRow } from "./sqlite-ai-runs-ops.js";
import type { SqliteDiscoveryJobEngine } from "./sqlite-discovery-jobs-ops.js";
import type { SqlitePassageEngine } from "./sqlite-passage-ops.js";
import type { PendingRelationUpsert } from "./sqlite-pending-relation-ops.js";

export interface RuntimeDocument {
  readonly document: SourceDocument;
  readonly content_markdown?: string;
  readonly wikilinks: WikilinkOccurrence[];
  /**
   * 1.0 逻辑知识域计算态（契约 06 §5.1，ADR-049）：由投影 enricher（见
   * `setProjectionEnricher`）在写行值前补齐；未注册/未计算时缺省——落库取 `[] / 0 / []`。
   * 领域计算逻辑归 Agent-Server（domains/ontology），core 只负责「有则如实落库」。
   */
  readonly resolved_domain_ids?: readonly string[];
  /**
   * v1.3 云端后台语义编译门禁列（ADR-073，契约 06 §5.1）：唯一由 core/policy.ts 按
   * `access_policy.ai_processing` ∩ 非黑名单投影（替代旧 `ai_accessible_all`）。
   */
  readonly ai_batch_allowed?: number;
  /** 原文 `source_tags[]`（划词建概念/知识域 match_tags 匹配的数据源）。 */
  readonly source_tags?: readonly string[];
  /** 系统级只读 PII 标记（ADR-056：隐私保护开启时扫描自动附加，关闭时保留已有标记）。 */
  readonly pii_tagged?: boolean;
  /** 命中敏感类别脱敏摘要（仅类别与次数，不含原文）。 */
  readonly pii_hit_summary?: string;
}

export interface RuntimeConcept {
  readonly concept: Concept;
  readonly file_sha256: string;
  readonly free_body_markdown: string;
  readonly format_error?: FormatError;
  readonly has_key_points_heading: boolean;
  /**
   * v1.3 MCP 暴露门禁列（ADR-073，契约 06 §5.1）：当且仅当概念所有所属域均在
   * `access_policy.mcp_exposure.allowed_domain_ids` 内且非默认域时为 1
   * （唯一由 core/policy.ts 投影，替代旧 `ai_accessible_all`）；缺省 0（Fail-Closed）。
   */
  readonly mcp_accessible?: number;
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

/**
 * 投影 enrichment 依赖倒置缝（Rule 1：core 禁 import domains）：知识域逻辑归属
 * （`resolved_domain_ids / ai_batch_allowed / mcp_accessible / source_tags`）与策略
 * 门禁列的计算由 domains/ontology 提供，经本回调注入 core 写路径；未注册时直通
 * （行值取 `[] / 0 / []` 缺省）。接线由 Agent-Server 在组合根（createApp）完成。
 */
interface ProjectionEnrichment {
  readonly resolved_domain_ids?: readonly string[];
  readonly ai_batch_allowed?: number;
  readonly mcp_accessible?: number;
  readonly source_tags?: readonly string[];
  readonly pii_tagged?: boolean;
  readonly pii_hit_summary?: string;
}

export type ProjectionEnricher = (input: {
  readonly document?: SourceDocument;
  readonly contentMarkdown?: string;
  readonly previousPiiTagged?: boolean;
  readonly previousPiiHitSummary?: string;
  readonly concept?: Concept;
}) => ProjectionEnrichment;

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
  readonly passages?: SqlitePassageEngine;

  rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult>;

  getMeta(): ReadModelMeta;
  getOntology(): OntologyFile;
  setOntology(ontology: OntologyFile): void;
  /**
   * v1.3（ADR-073）：生效态访问策略与旧库内存派生标记（`GET /api/settings/access-policy`
   * 数据源）。`setOntology` 在装载时统一经 `withEffectiveAccessPolicy` 派生——本方法返回的
   * `access_policy` 恒有值，`migrated_from_legacy=true` 表示当前生效态来自旧库内存派生、
   * 尚未写盘固化。
   */
  getAccessPolicyState(): {
    readonly access_policy: AccessPolicy;
    readonly migrated_from_legacy: boolean;
  };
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

  /**
   * v1.0 AI/PII/MCP 审计流水（契约 06 §5.2 ai_audit_logs，OTel GenAI 字段约定，
   * 默认不记正文）。`retentionDays` 传入时写入后按契约 §5.3 抽样触发过期清理。
   */
  appendAiAuditLog(entry: NewAiAuditLog, retentionDays?: number): AiAuditLog;
  /** 按 created_at DESC 返回最近 AI/PII/MCP 审计流水；`correlationId` 传入时按关联 ID 过滤（v2.1 契约 07 §2.5）。 */
  listRecentAuditLogs(limit: number, correlationId?: string): AiAuditLog[];
  /** 审计过期清理（启动时 / 修改保留天数时调用，契约 06 §5.3）；返回删除行数。 */
  pruneExpiredAuditLogs(retentionDays: number): number;
  /**
   * v2.1 M19（ARE `DRAFT_LIFECYCLE`，契约 06 §5.6）：清退超龄 Wiki 草稿，返回删除行数。
   * 派生 SQLite 存储实现；其余实现可省略（生命周期清扫按需降级为空操作）。
   */
  purgeExpiredWikiDrafts?(ttlDays: number): number;

  /** 最近 AI 运行记录（started_at DESC），`GET /api/ai/status` 的 last_run 数据源。 */
  listRecentAiRuns(limit: number): AiRun[];
  /** 最近一次 AI 运行记录（无任何运行时返回 null）。 */
  getLatestAiRun(): AiRun | null;

  /**
   * 注册投影 enrichment 回调（依赖倒置缝，见 `ProjectionEnricher`）。传 null 注销。
   * 注册后对随后所有 RuntimeDocument / RuntimeConcept 写路径生效（含批量 upsert 与
   * `clearAndMirror` 重建镜像）。
   */
  setProjectionEnricher(enricher: ProjectionEnricher | null): void;
  /** 注册搜索片段脱敏回调（Rule 1 依赖倒置缝，ADR-056：PII 标记文档在 ⌘K 摘要中脱敏展示）。 */
  setSnippetSanitizer?(sanitizer: ((text: string) => string) | null): void;
  /**
   * v3.0 M24（契约 06 §一.2）：注册概念 `updated_at` 时间源回调（Rule 1 依赖倒置缝）：
   * 优先 collab.sqlite `concept_revisions/activity_events` 最近时间，无协作记录回落
   * 概念页文件 `mtime`；由组合根注入 domains 侧实现，未注册时卡片不产 `updated_at`。
   */
  setConceptUpdatedAtResolver?(resolver: ((conceptId: string) => string | undefined) | null): void;
  conceptUpdatedAtOf?(conceptId: string): string | undefined;

  listConcepts(filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    domain_id?: string;
    group_by?: ConceptGroupBy;
    q?: string;
    actor?: ActorFilter;
  }): ListConceptsResponse;
  getConceptById(id: string): RuntimeConcept | undefined;
  setRuntimeConcept(record: RuntimeConcept): void;
  removeRuntimeConcept(id: string): void;

  getPendingConcept(pendingKey: string): PendingConcept | undefined;
  listPendingConcepts(actor?: ActorFilter): PendingConcept[];
  setPendingConcepts(items: readonly PendingConcept[]): void;
  upsertPendingConcept(item: PendingConcept): void;
  /** 证据路径保鲜（#76）：仅回写候选 `evidence_json` 并同步内存镜像，不改发现时间等其余列。 */
  updatePendingEvidence(pendingKey: string, evidence: readonly Evidence[]): void;
  removePendingConcept(pendingKey: string): void;
  /** M9：全量 pending 行回读（重建回填内存镜像用，含 `llm_discovery` M9 扩列字段）。 */
  listAllPendingRows(): PendingConcept[];

  // --- M9 AI 提案原语（契约 06 §5.2：全部仅驻留 .cheeses/index.sqlite，绝不写真身） ---

  /** 批量删除 pending 候选并级联清理引用它们的归并组与候选关系（单事务）。 */
  removePendingsWithCascade(pendingKeys: readonly string[]): void;
  /** 候选概念确认落盘后将 pending_relations 端点升级为正式概念 ID，并清理关联归并组。 */
  promotePendingEndpoint?(pendingKey: string, conceptId: string, conceptName: string): void;
  insertSynonymCluster(cluster: SynonymCluster): void;
  listSynonymClusters(actor?: ActorFilter): SynonymCluster[];
  deleteSynonymCluster(clusterId: string): boolean;
  insertPendingRelation(rel: PendingRelationUpsert): void;
  listPendingRelations(actor?: ActorFilter): PendingRelation[];
  getPendingRelation(pendingRelId: string): PendingRelation | null;
  deletePendingRelation(pendingRelId: string): boolean;
  /** 候选关系证据路径保鲜（#76）：仅回写 `evidence_json`。 */
  updatePendingRelationEvidence(pendingRelId: string, evidence: readonly Evidence[]): void;
  upsertWikiDraft(draft: WikiDraft): void;
  getWikiDraftByConcept(conceptId: string): WikiDraft | null;
  getWikiDraft(draftId: string): WikiDraft | null;
  deleteWikiDraft(draftId: string): boolean;
  insertAiRun(run: NewAiRunRow): void;
  /** v3.7 W3：启动清扫把遗留 running 的证据整理作业标中断（sqlite 实现提供）。 */
  markEvidenceRunsInterrupted?: () => number;
  getLatestCompletedRun(taskType: string): AiRun | null;
  updateAiRunStatus(
    runId: string,
    patch: {
      readonly status: AiRunStatus;
      readonly scopeDocIds?: readonly string[];
      readonly docHashes?: Readonly<Record<string, string>>;
      readonly piiRedactedCount?: number;
      readonly piiSkippedCount?: number;
      readonly filteredHallucinationCount?: number;
      readonly errorMessage?: string | null;
      readonly finishedAt?: string | null;
    },
  ): void;

  /** v3.0 M22（VAL-16）：异步发现作业与块级缓存原语（仅派生 SQLite 层）。 */
  readonly discoveryJobs?: SqliteDiscoveryJobEngine;
  /** v3.0 M22：派生当前未解决的单文档 AI 发现失败映射（按 document_id 索引）。 */
  listUnresolvedDiscoveryErrors?(): Map<string, DiscoveryJobDocError>;

  listDocuments(filter?: {
    drifted_only?: boolean;
    q?: string;
    actor?: ActorFilter;
  }): RuntimeDocument[];
  getDocumentById(id: string): RuntimeDocument | undefined;
  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined;
  setRuntimeDocument(doc: RuntimeDocument): void;
  removeRuntimeDocument(id: string): void;

  listRelations(): RuntimeRelation[];
  getRelationById(id: string): RuntimeRelation | undefined;
  getRelationsForConcept(conceptId: string): RuntimeRelation[];
  setRuntimeRelation(rel: RuntimeRelation): void;
  removeRuntimeRelation(id: string): void;

  getGraph(options?: {
    center_id?: string;
    relation_type?: string;
    actor?: ActorFilter;
  }): GraphResponse;

  /** ⌘K aggregate search over concepts, aliases, key points, free properties, and document bodies. */
  search(query: SearchQuery, actor?: ActorFilter): SearchResponse;

  /** Paginated FTS5 concept-id recall in BM25 rank order (used by MCP recall to scan past unauthorized rows). */
  matchConceptIdsFts(query: string, limit: number, offset?: number): string[];

  /** Paginated FTS5 document-id recall in BM25 rank order (M35: independent document search pagination). */
  matchDocumentIdsFts?(query: string, limit: number, offset?: number): string[];

  /** FTS5 reverse wakeup: historical unlinked document fragments matching a concept (AC-R4-05). */
  wakeup(conceptId: string, actor?: ActorFilter): ConceptWakeupResponse;
}
