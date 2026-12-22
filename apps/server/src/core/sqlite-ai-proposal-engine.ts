import type {
  AiAuditLog,
  AiRun,
  Evidence,
  NewAiAuditLog,
  PendingConcept,
  PendingRelation,
  SynonymCluster,
  WikiDraft,
} from "@cheeses/shared";
import type Database from "better-sqlite3";
import {
  appendAiAuditLogOp,
  listRecentAiRunsOp,
  listRecentAuditLogsOp,
  pruneExpiredAuditLogsOp,
  pruneSupersededLlmPendingsOp,
  readDocumentPiiMarksOp,
  upsertPendingOp,
} from "./sqlite-ai-ops.js";
import {
  type AiRunStatusPatch,
  type NewAiRunRow,
  getLatestCompletedRunOp,
  insertAiRunOp,
  markEvidenceRunsInterruptedOp,
  updateAiRunStatusOp,
} from "./sqlite-ai-runs-ops.js";
import {
  type PendingRelationUpsert,
  deletePendingRelationOp,
  deletePendingRelationsTouchingRefOp,
  getPendingRelationOp,
  insertPendingRelationOp,
  listPendingRelationsOp,
  promotePendingRelationEndpointOp,
  updatePendingRelationEvidenceOp,
} from "./sqlite-pending-relation-ops.js";
import {
  deleteClustersTouchingPendingsOp,
  deleteSynonymClusterOp,
  deleteWikiDraftOp,
  getWikiDraftByConceptOp,
  getWikiDraftOp,
  insertSynonymClusterOp,
  listAllPendingRowsOp,
  listSynonymClustersOp,
  purgeExpiredWikiDraftsOp,
  updatePendingEvidenceOp,
  upsertWikiDraftOp,
} from "./sqlite-proposal-ops.js";

/**
 * `.cheeses/index.sqlite` M9 AI 提案与 AI 运行态写读原语组合件（契约 06 §5.2/§5.3）：
 * ai_audit_logs / ai_runs / synonym_clusters / pending_relations / wiki_drafts /
 * pending_concepts 的落库原语集中于此，`SqliteIndexEngine` 以组合 + 自绑定别名复用
 * （宿主公开方法名与行为不变，同时满足单文件 ≤400 行门禁）。方法统一为箭头属性自绑定，
 * 宿主可安全做 `xxx = this.proposals.xxx` 别名转发；`getDb` 惰性取当前连接
 * （recreateCleanDatabase 换库后依旧指向新连接，事务/savepoint 语义与原实现一致）。
 */
export class SqliteAiProposalEngine {
  private readonly getDb: () => Database.Database;
  private readonly markNeedsRebuild: (reason: string) => void;

  constructor(getDb: () => Database.Database, markNeedsRebuild: (reason: string) => void) {
    this.getDb = getDb;
    this.markNeedsRebuild = markNeedsRebuild;
  }

  private tx<T>(fn: () => T): T {
    return this.getDb().transaction(fn)();
  }

  // --- v1.0 AI 提案与审计（契约 06 §5.2/§5.3） ---

  /** 审计过期清理（启动时 / 修改保留天数时调用）；返回删除行数。 */
  pruneExpiredAuditLogs = (retentionDays: number): number =>
    pruneExpiredAuditLogsOp(this.getDb(), retentionDays);

  /** 追加 AI/PII/MCP 审计流水（按保留天数抽样触发过期清理，契约 06 §5.3）。 */
  appendAiAuditLog = (entry: NewAiAuditLog, retentionDays?: number): AiAuditLog =>
    this.tx(() => appendAiAuditLogOp(this.getDb(), entry, retentionDays));

  /** 最近 AI/PII/MCP 审计流水（created_at DESC），统一「运行与审计流水」查询用；可按关联 ID 过滤。 */
  listRecentAuditLogs = (limit: number, correlationId?: string): AiAuditLog[] =>
    listRecentAuditLogsOp(this.getDb(), limit, this.markNeedsRebuild, correlationId);

  /** 最近 AI 运行记录（started_at DESC），`GET /api/ai/status` last_run 数据源。 */
  listRecentAiRuns = (limit: number): AiRun[] =>
    listRecentAiRunsOp(this.getDb(), limit, this.markNeedsRebuild);

  /** 已持久化文档 PII 系统标记（ADR-056：关闭检测/重启重建时保留既有标记）。 */
  readDocumentPiiMarks = () => readDocumentPiiMarksOp(this.getDb());

  /** 重建后剔除已被确认/驳回覆盖的 llm_discovery 候选；返回删除行数。 */
  pruneSupersededLlmPendings = (
    certifiedNormalizedNames: ReadonlySet<string>,
    rejectedConceptNormalizedNames: ReadonlySet<string>,
  ): number =>
    pruneSupersededLlmPendingsOp(
      this.getDb(),
      certifiedNormalizedNames,
      rejectedConceptNormalizedNames,
    );

  // --- pending_concepts 全量回读与事务级清理 ---

  /** 全量 pending 行回读（重建后回填内存镜像 / 管线增量去重共用；含 M9 扩列字段）。 */
  listAllPendingRows = (): PendingConcept[] => listAllPendingRowsOp(this.getDb());

  /** 证据路径保鲜（#76）：仅回写候选 `evidence_json`，发现时间等其余列不动。 */
  updatePendingEvidence = (pendingKey: string, evidence: readonly Evidence[]): void => {
    updatePendingEvidenceOp(this.getDb(), pendingKey, JSON.stringify(evidence));
  };

  /** 事务内追加 pending 概念并同步清理指向它的归并组残留（采纳/合并路径共用）。 */
  insertPendingWithClusterCleanup = (
    item: PendingConcept,
    pendingKeysToCleanup: readonly string[],
  ): void => {
    this.tx(() => {
      upsertPendingOp(this.getDb(), item);
      deleteClustersTouchingPendingsOp(this.getDb(), pendingKeysToCleanup);
    });
  };

  /** 事务内批量删除 pending 候选并清理引用它们的归并组与候选关系（防悬空引用）。 */
  removePendingsWithCascade = (pendingKeys: readonly string[]): void => {
    this.tx(() => {
      for (const key of pendingKeys) {
        this.getDb().prepare("DELETE FROM pending_concepts WHERE pending_key = ?").run(key);
        deletePendingRelationsTouchingRefOp(this.getDb(), key);
      }
      deleteClustersTouchingPendingsOp(this.getDb(), pendingKeys);
    });
  };

  /** 候选概念确认落盘后升级 pending_relations 端点为正式概念 ID 并清理涉及的归并组（单事务）。 */
  promotePendingEndpoint = (pendingKey: string, conceptId: string, conceptName: string): void => {
    this.tx(() => {
      promotePendingRelationEndpointOp(this.getDb(), pendingKey, conceptId, conceptName);
      deleteClustersTouchingPendingsOp(this.getDb(), [pendingKey]);
    });
  };

  /**
   * P2（评审项）归并采纳原子化：成员候选级联清理 → 涉及归并组清理 → 合并主词回写 →
   * 本集群删除，全部包进单个事务（任一步失败整体回滚，杜绝「成员已删、主词未回写」
   * 的中间态假空）。
   */
  applyClusterMergePending = (
    merged: PendingConcept,
    memberKeys: readonly string[],
    clusterId: string,
  ): void => {
    this.tx(() => {
      for (const key of memberKeys) {
        this.getDb().prepare("DELETE FROM pending_concepts WHERE pending_key = ?").run(key);
        deletePendingRelationsTouchingRefOp(this.getDb(), key);
      }
      deleteClustersTouchingPendingsOp(this.getDb(), memberKeys);
      upsertPendingOp(this.getDb(), merged);
      deleteSynonymClusterOp(this.getDb(), clusterId);
    });
  };

  // --- synonym_clusters（阶段 2 同义归并建议） ---

  insertSynonymCluster = (cluster: SynonymCluster): void => {
    insertSynonymClusterOp(this.getDb(), cluster);
  };

  listSynonymClusters = (): SynonymCluster[] => listSynonymClustersOp(this.getDb());

  deleteSynonymCluster = (clusterId: string): boolean =>
    deleteSynonymClusterOp(this.getDb(), clusterId);

  // --- pending_relations（AI 待确认候选关系；图谱主画布 0 渲染） ---

  insertPendingRelation = (rel: PendingRelationUpsert): void => {
    insertPendingRelationOp(this.getDb(), rel);
  };

  listPendingRelations = (): PendingRelation[] => listPendingRelationsOp(this.getDb());

  getPendingRelation = (pendingRelId: string): PendingRelation | null =>
    getPendingRelationOp(this.getDb(), pendingRelId);

  deletePendingRelation = (pendingRelId: string): boolean =>
    deletePendingRelationOp(this.getDb(), pendingRelId);

  /** 候选关系证据路径保鲜（#76）：仅回写 `evidence_json`，其余列不动。 */
  updatePendingRelationEvidence = (pendingRelId: string, evidence: readonly Evidence[]): void => {
    updatePendingRelationEvidenceOp(this.getDb(), pendingRelId, JSON.stringify(evidence));
  };

  // --- wiki_drafts（LLM Wiki 概念页正文预览草稿，含 CAS 双指纹） ---

  upsertWikiDraft = (draft: WikiDraft): void => {
    upsertWikiDraftOp(this.getDb(), draft);
  };

  getWikiDraftByConcept = (conceptId: string): WikiDraft | null =>
    getWikiDraftByConceptOp(this.getDb(), conceptId);

  getWikiDraft = (draftId: string): WikiDraft | null => getWikiDraftOp(this.getDb(), draftId);

  deleteWikiDraft = (draftId: string): boolean => deleteWikiDraftOp(this.getDb(), draftId);

  /** v2.1 M19：清退超龄 Wiki 草稿（契约 06 §5.6），返回删除行数。 */
  purgeExpiredWikiDrafts = (ttlDays: number): number =>
    purgeExpiredWikiDraftsOp(this.getDb(), ttlDays);

  // --- ai_runs 写入与增量水位 ---

  insertAiRun = (run: NewAiRunRow): void => {
    insertAiRunOp(this.getDb(), run);
  };

  /** 最近一次完成态 discovery 运行（增量判定的 `(document_id, content_hash)` 水位）。 */
  getLatestCompletedRun = (taskType: string): AiRun | null =>
    getLatestCompletedRunOp(this.getDb(), taskType);

  updateAiRunStatus = (runId: string, patch: AiRunStatusPatch): void => {
    updateAiRunStatusOp(this.getDb(), runId, patch);
  };

  /** v3.7 W3：启动清扫把遗留 running 的证据整理作业标中断（绝不自动续跑）。 */
  markEvidenceRunsInterrupted = (): number => markEvidenceRunsInterruptedOp(this.getDb());
}
