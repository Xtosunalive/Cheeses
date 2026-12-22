import {
  type AiRun,
  type DiscoveryJobDocError,
  type Evidence,
  type PendingConcept,
  type PendingRelation,
  type SynonymCluster,
  WIKI_DRAFT_TTL_DAYS,
  type WikiDraft,
} from "@cheeses/shared";
import type { ActorFilter } from "./member-source-dirs.js";
import { canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeDocument } from "./read-model.js";
import type { AiRunStatusPatch, NewAiRunRow } from "./sqlite-ai-runs-ops.js";
import type { SqliteDiscoveryJobEngine } from "./sqlite-discovery-jobs-ops.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import type { SqlitePassageEngine } from "./sqlite-passage-ops.js";
import type { PendingRelationUpsert } from "./sqlite-pending-relation-ops.js";
import { matchConceptIdsByFts, matchDocumentIdsByFts } from "./sqlite-search.js";

/**
 * `SqliteFtsReadModelStore` 的 M9 AI 提案原语基类（契约 06 §5.2：全部仅派生层，
 * 绝不触真身）。以「抽象宿主 + 继承」组合替代逐方法薄转发：公开方法名、签名与行为
 * 逐一保持不变，同时满足单文件 ≤400 行门禁（delegate 对象 + 16 个转发方法会引入
 * ~60 行转发与定值断言样板）。宿主 store 需提供 engine 与 pendingConcepts 内存镜像。
 */
export abstract class SqliteProposalStoreBase {
  protected abstract readonly engine: SqliteIndexEngine;
  protected abstract readonly pendingConcepts: Map<string, PendingConcept>;
  abstract readonly documentsById: Map<string, RuntimeDocument>;

  get discoveryJobs(): SqliteDiscoveryJobEngine {
    return this.engine.discoveryJobs;
  }

  get passages(): SqlitePassageEngine {
    return this.engine.passages;
  }

  /** v3.0 M22：按最近作业与最新非 running 运行水位派生当前未解决的单文档 AI 发现失败映射（P1 #4：部分失败批次中已成功文档即时清退旧错）。 */
  listUnresolvedDiscoveryErrors(): Map<string, DiscoveryJobDocError> {
    const latestAnyRun = this.getLatestAiRun();
    const latestTerminalHashes =
      latestAnyRun && latestAnyRun.status !== "running"
        ? latestAnyRun.doc_hashes
        : (this.getLatestCompletedRun("discovery")?.doc_hashes ?? {});
    const currentHashes = new Map<string, string>();
    for (const [docId, rt] of this.documentsById) {
      currentHashes.set(docId, rt.document.content_hash);
    }
    return this.engine.discoveryJobs.listUnresolvedDocumentErrors(
      latestTerminalHashes,
      currentHashes,
    );
  }

  /** M9：全量 pending 行回读（重建回填内存镜像用，含 `llm_discovery` M9 扩列字段）。 */
  listAllPendingRows(): PendingConcept[] {
    return this.engine.listAllPendingRows();
  }

  /**
   * 候选证据路径保鲜（#76）：仅回写 `evidence_json` 并同步内存镜像，发现时间等其余列不动。
   */
  updatePendingEvidence(pendingKey: string, evidence: readonly Evidence[]): void {
    this.engine.updatePendingEvidence(pendingKey, evidence);
    const pending = this.pendingConcepts.get(pendingKey);
    if (pending) {
      this.pendingConcepts.set(pendingKey, { ...pending, evidence: [...evidence] });
    }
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

  listSynonymClusters(actor?: ActorFilter): SynonymCluster[] {
    const all = this.engine.listSynonymClusters();
    if (!actor) return all;
    return all.filter((cluster) => {
      if (
        cluster.target_mode === "merge_pending" &&
        !canActorSeeAuthor(actor, this.pendingConcepts.get(cluster.primary_key)?.owner_user_id)
      ) {
        return false;
      }
      return cluster.member_pending_keys.every((key) =>
        canActorSeeAuthor(actor, this.pendingConcepts.get(key)?.owner_user_id),
      );
    });
  }

  deleteSynonymCluster(clusterId: string): boolean {
    return this.engine.deleteSynonymCluster(clusterId);
  }

  insertPendingRelation(rel: PendingRelationUpsert): void {
    this.engine.insertPendingRelation(rel);
  }

  listPendingRelations(actor?: ActorFilter): PendingRelation[] {
    const all = this.engine.listPendingRelations();
    if (!actor) return all;
    return all.filter((rel) => {
      if (
        rel.source_ref_kind === "pending" &&
        !canActorSeeAuthor(actor, this.pendingConcepts.get(rel.source_ref)?.owner_user_id)
      ) {
        return false;
      }
      if (
        rel.target_ref_kind === "pending" &&
        !canActorSeeAuthor(actor, this.pendingConcepts.get(rel.target_ref)?.owner_user_id)
      ) {
        return false;
      }
      return true;
    });
  }

  getPendingRelation(pendingRelId: string): PendingRelation | null {
    return this.engine.getPendingRelation(pendingRelId);
  }

  deletePendingRelation(pendingRelId: string): boolean {
    return this.engine.deletePendingRelation(pendingRelId);
  }

  /** 候选关系证据路径保鲜（#76）：仅回写 `evidence_json`（关系行读侧现读，无内存镜像）。 */
  updatePendingRelationEvidence(pendingRelId: string, evidence: readonly Evidence[]): void {
    this.engine.updatePendingRelationEvidence(pendingRelId, evidence);
  }

  upsertWikiDraft(draft: WikiDraft): void {
    // v2.1 M19（ARE `DRAFT_LIFECYCLE`，契约 06 §5.6）：写入时同步清扫过龄草稿（TTL 14 天）。
    this.engine.purgeExpiredWikiDrafts(WIKI_DRAFT_TTL_DAYS);
    this.engine.upsertWikiDraft(draft);
  }

  /** v2.1 M19：清退超龄 Wiki 草稿（启动遗留清扫入口），返回删除行数。 */
  purgeExpiredWikiDrafts(ttlDays: number): number {
    return this.engine.purgeExpiredWikiDrafts(ttlDays);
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

  /** 最近 AI 运行记录（started_at DESC），供未解决失败映射取最新非 running 水位（P1 #4）。 */
  getLatestAiRun(): AiRun | null {
    const runs = this.engine.listRecentAiRuns(1);
    return runs[0] ?? null;
  }

  /** 最近一次完成态 discovery 运行（增量判定的 `(document_id, content_hash)` 水位）。 */
  getLatestCompletedRun(taskType: string): AiRun | null {
    return this.engine.getLatestCompletedRun(taskType);
  }

  updateAiRunStatus(runId: string, patch: AiRunStatusPatch): void {
    this.engine.updateAiRunStatus(runId, patch);
  }

  /** v3.7 W3：启动清扫把遗留 running 的证据整理 ai_runs 标中断（绝不自动续跑）。 */
  markEvidenceRunsInterrupted(): number {
    return this.engine.markEvidenceRunsInterrupted();
  }

  /** 分页 FTS5 概念 ID 召回（按 BM25 rank 排序），供 MCP 三路召回跨过未授权概念段（#58）。 */
  matchConceptIdsFts(query: string, limit: number, offset = 0): string[] {
    return matchConceptIdsByFts(this.engine, query, limit, offset);
  }

  /** 分页 FTS5 文档 ID 召回（按 BM25 rank 排序），供 M35 工作台文档续读跨过不可见文档。 */
  matchDocumentIdsFts(query: string, limit: number, offset = 0): string[] {
    return matchDocumentIdsByFts(this.engine, query, limit, offset);
  }
}
