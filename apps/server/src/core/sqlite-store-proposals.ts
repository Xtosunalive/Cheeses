import type {
  AiRun,
  PendingConcept,
  PendingRelation,
  SynonymCluster,
  WikiDraft,
} from "@cheeses/shared";
import type { AiRunStatusPatch, NewAiRunRow } from "./sqlite-ai-runs-ops.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import type { PendingRelationUpsert } from "./sqlite-proposal-ops.js";

/**
 * `SqliteFtsReadModelStore` 的 M9 AI 提案原语基类（契约 06 §5.2：全部仅派生层，
 * 绝不触真身）。以「抽象宿主 + 继承」组合替代逐方法薄转发：公开方法名、签名与行为
 * 逐一保持不变，同时满足单文件 ≤400 行门禁（delegate 对象 + 16 个转发方法会引入
 * ~60 行转发与定值断言样板）。宿主 store 需提供 engine 与 pendingConcepts 内存镜像。
 */
export abstract class SqliteProposalStoreBase {
  protected abstract readonly engine: SqliteIndexEngine;
  protected abstract readonly pendingConcepts: Map<string, PendingConcept>;

  /** M9：全量 pending 行回读（重建回填内存镜像用，含 `llm_discovery` M9 扩列字段）。 */
  listAllPendingRows(): PendingConcept[] {
    return this.engine.listAllPendingRows();
  }

  /** 批量删除 pending 候选并级联清理引用它们的归并组与候选关系（单事务），同步内存镜像。 */
  removePendingsWithCascade(pendingKeys: readonly string[]): void {
    this.engine.removePendingsWithCascade(pendingKeys);
    for (const key of pendingKeys) {
      this.pendingConcepts.delete(key);
    }
  }

  /** 候选概念确认落盘后将 pending_relations 中指向它的端点升级为正式概念 ID，并清理关联归并组。 */
  promotePendingEndpoint(pendingKey: string, conceptId: string, conceptName: string): void {
    this.engine.promotePendingEndpoint(pendingKey, conceptId, conceptName);
  }

  /**
   * P2（评审项）归并采纳原子化：DB 侧单事务完成「成员级联清理 → 涉及归并组清理 →
   * 合并主词回写 → 本集群删除」，随后同步内存镜像（终态与三步路径一致，仅收紧事务
   * 边界，杜绝中间态假空）。
   */
  applyClusterMergePending(
    merged: PendingConcept,
    memberKeys: readonly string[],
    clusterId: string,
  ): void {
    this.engine.applyClusterMergePending(merged, memberKeys, clusterId);
    for (const key of memberKeys) {
      this.pendingConcepts.delete(key);
    }
    this.pendingConcepts.set(merged.pending_key, merged);
  }

  // --- M9 AI 提案原语（SQLite 事务直写，绝不触真身） ---

  insertSynonymCluster(cluster: SynonymCluster): void {
    this.engine.insertSynonymCluster(cluster);
  }

  listSynonymClusters(): SynonymCluster[] {
    return this.engine.listSynonymClusters();
  }

  deleteSynonymCluster(clusterId: string): boolean {
    return this.engine.deleteSynonymCluster(clusterId);
  }

  insertPendingRelation(rel: PendingRelationUpsert): void {
    this.engine.insertPendingRelation(rel);
  }

  listPendingRelations(): PendingRelation[] {
    return this.engine.listPendingRelations();
  }

  getPendingRelation(pendingRelId: string): PendingRelation | null {
    return this.engine.getPendingRelation(pendingRelId);
  }

  deletePendingRelation(pendingRelId: string): boolean {
    return this.engine.deletePendingRelation(pendingRelId);
  }

  upsertWikiDraft(draft: WikiDraft): void {
    this.engine.upsertWikiDraft(draft);
  }

  getWikiDraftByConcept(conceptId: string): WikiDraft | null {
    return this.engine.getWikiDraftByConcept(conceptId);
  }

  getWikiDraft(draftId: string): WikiDraft | null {
    return this.engine.getWikiDraft(draftId);
  }

  deleteWikiDraft(draftId: string): boolean {
    return this.engine.deleteWikiDraft(draftId);
  }

  insertAiRun(run: NewAiRunRow): void {
    this.engine.insertAiRun(run);
  }

  /** 最近一次完成态 discovery 运行（增量判定的 `(document_id, content_hash)` 水位）。 */
  getLatestCompletedRun(taskType: string): AiRun | null {
    return this.engine.getLatestCompletedRun(taskType);
  }

  updateAiRunStatus(runId: string, patch: AiRunStatusPatch): void {
    this.engine.updateAiRunStatus(runId, patch);
  }
}
