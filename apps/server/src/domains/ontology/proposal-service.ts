import {
  type AiPreferences,
  type AuthContext,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type ClusterAcceptRequest,
  type ClusterAcceptResponse,
  type ClusterSplitResponse,
  DEFAULT_AI_PREFERENCES,
  type ListPendingRelationsResponse,
  type OntologyFile,
  type PendingRelationConfirmRequest,
  type PendingRelationConfirmResponse,
  type PendingRelationReviewItem,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  type UpdateAiPreferencesRequest,
  type UpdateAiPreferencesResponse,
  assertWriteRole,
} from "@cheeses/shared";
import { isPendingDraftReadyToConfirm } from "../../core/command-pending.js";
import type { CommandService } from "../../core/command.js";
import { isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { enrichPendingRelationsWithEndpointAuthors } from "./concept-cross-user-projection.js";

/**
 * M9 提案编排服务（契约 07 §2.1/§2.2；落盘写经 Command 串行队列，派生层操作直走 store）：
 * - `acceptCluster` / `confirmPendingRelation` / `rejectPendingRelation`：真身写通道
 *   （`core/command-proposals.ts` 实现），本服务仅做入队转发与权限门；
 * - `splitCluster`：拆开同义归并组（仅删派生层集群行，恢复独立候选，零真身写入）；
 * - `updateAiPreferences`：原子更新 `ontology.yaml#ai_preferences`（契约 06 §四：
 *   修改 AI 偏好**不递增** ontology_version）。
 */
export class ProposalService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  private assertPendingKeysOwnedByActor(pendingKeys: readonly string[], auth: AuthContext): void {
    for (const key of pendingKeys) {
      const pending = this.store.getPendingConcept(key);
      if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "无权操作其他作者的待确认概念候选。");
      }
    }
  }

  /** 划词 1 击暂存 / 速收模式（v1.4 ADR-086：仅写 SQLite，不写真身概念页）。 */
  async stashPendingConcept(
    input: StashPendingConceptRequest,
    auth: AuthContext,
  ): Promise<StashPendingConceptResponse> {
    assertLocalOwner(auth);
    const doc = this.store.getDocumentById(input.evidence.document_id);
    if (doc && !canActorSeeAuthor(auth, doc.document.author_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权在他人的原始文档上创建待确认候选。");
    }
    return this.command.stashPendingConcept(input, auth);
  }

  /** 批量确认待确认概念（v1.4 M14c：Command 串行队列内逐条校验 VAL-03 落盘）。 */
  async batchConfirmPendingConcepts(
    input: BatchPendingKeysRequest,
    auth: AuthContext,
  ): Promise<BatchConfirmConceptsResponse> {
    assertLocalOwner(auth);
    this.assertPendingKeysOwnedByActor(input.pending_keys, auth);
    return this.command.batchConfirmPendingConcepts(input, auth);
  }

  /** 批量忽略待确认概念（v1.4 M14c：单次原子写 decisions.yaml 并级联清派生项）。 */
  async batchRejectPendingConcepts(
    input: BatchPendingKeysRequest,
    auth: AuthContext,
  ): Promise<BatchRejectConceptsResponse> {
    assertLocalOwner(auth);
    this.assertPendingKeysOwnedByActor(input.pending_keys, auth);
    return this.command.batchRejectPendingConcepts(input, auth);
  }

  /** 采纳同义归并组（merge_pending / attach_certified，真身写经 Command 队列）。 */
  async acceptCluster(
    clusterId: string,
    input: ClusterAcceptRequest,
    auth: AuthContext,
  ): Promise<ClusterAcceptResponse> {
    assertLocalOwner(auth);
    const cluster = this.store.listSynonymClusters().find((c) => c.cluster_id === clusterId);
    if (cluster) {
      this.assertPendingKeysOwnedByActor(cluster.member_pending_keys, auth);
    }
    return this.command.acceptCluster(clusterId, input, auth);
  }

  /** 拆开同义归并组：仅删派生层集群行（候选恢复独立，0 真身写入）。 */
  async splitCluster(clusterId: string, auth: AuthContext): Promise<ClusterSplitResponse> {
    assertLocalOwner(auth);
    const cluster = this.store.listSynonymClusters().find((c) => c.cluster_id === clusterId);
    if (cluster) {
      this.assertPendingKeysOwnedByActor(cluster.member_pending_keys, auth);
    }
    const removed = this.store.deleteSynonymCluster(clusterId);
    if (!removed) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的同义词归并建议，请刷新后重试。");
    }
    return { split: true };
  }

  /** 确认 AI 候选关系（VAL-04 / VAL-02 后落盘 relations.yaml；支持端点联动确认）。 */
  async confirmPendingRelation(
    pendingRelId: string,
    input: PendingRelationConfirmRequest,
    auth: AuthContext,
  ): Promise<PendingRelationConfirmResponse> {
    assertLocalOwner(auth);
    return this.command.confirmPendingRelation(pendingRelId, input, auth);
  }

  /** 忽略 AI 候选关系（写 decisions.yaml 永久驳回指纹，永不复活）。 */
  async rejectPendingRelation(
    pendingRelId: string,
    auth: AuthContext,
  ): Promise<{ rejected: true }> {
    assertLocalOwner(auth);
    return this.command.rejectPendingRelation(pendingRelId, auth);
  }

  /**
   * `PATCH /api/settings/ai-preferences`：原子更新 `ontology.yaml#ai_preferences`
   * （不递增 ontology_version，契约 06 §四）。
   */
  async updateAiPreferences(
    input: UpdateAiPreferencesRequest,
    auth: AuthContext,
  ): Promise<UpdateAiPreferencesResponse> {
    assertLocalOwner(auth);
    const next = await this.command.enqueue(async () => {
      const loaded = loadOntologyFile(this.command.libraryRealDir);
      const current: OntologyFile = loaded.exists ? loaded.file : this.store.getOntology();
      const merged: AiPreferences = {
        ...DEFAULT_AI_PREFERENCES,
        ...current.ai_preferences,
        ...(input.enable_synonym_clustering !== undefined
          ? { enable_synonym_clustering: input.enable_synonym_clustering }
          : {}),
        ...(input.enable_relation_candidates !== undefined
          ? { enable_relation_candidates: input.enable_relation_candidates }
          : {}),
        ...(input.discovery_prompt_prefix !== undefined
          ? { discovery_prompt_prefix: input.discovery_prompt_prefix }
          : {}),
        ...(input.wiki_prompt_prefix !== undefined
          ? { wiki_prompt_prefix: input.wiki_prompt_prefix }
          : {}),
      };
      const updated: OntologyFile = { ...current, ai_preferences: merged };
      // 经 Command 升级原语落盘：旧库缺 access_policy 时在同一原子写内完成 v1.3 升级
      await this.command.persistOntologyUnlocked(updated);
      return merged;
    });
    return { ai_preferences: next };
  }

  /** 读通道：同义归并组列表（`GET /api/concepts` clusters 数据源）。 */
  listClusters(actor?: ActorFilter) {
    return this.store.listSynonymClusters(actor);
  }

  /**
   * 读通道：全局待确认候选关系集中审阅列表（v1.4 ADR-087，`GET /api/relations/pending`）。
   * 自动剔除命中黑名单隔离的候选关系，并一次性补齐双端 `*_ready_to_confirm` 状态。
   */
  listPendingRelations(actor?: ActorFilter): ListPendingRelationsResponse {
    const ignorePaths = this.store.getOntology().ignore_paths;
    const resolveDoc = (docId: string) => this.store.getDocumentById(docId)?.document;
    const items: PendingRelationReviewItem[] = [];
    for (const rel of enrichPendingRelationsWithEndpointAuthors(
      this.store,
      this.store.listPendingRelations(actor),
    )) {
      if (isPendingEvidenceQuarantined(rel.evidence, ignorePaths, resolveDoc)) {
        continue;
      }
      const sourceExists =
        rel.source_ref_kind === "concept"
          ? Boolean(this.store.getConceptById(rel.source_ref))
          : Boolean(this.store.getPendingConcept(rel.source_ref));
      const targetExists =
        rel.target_ref_kind === "concept"
          ? Boolean(this.store.getConceptById(rel.target_ref))
          : Boolean(this.store.getPendingConcept(rel.target_ref));
      if (!sourceExists || !targetExists) {
        continue;
      }
      const sourceReady =
        rel.source_ref_kind === "concept" ||
        isPendingDraftReadyToConfirm(this.store.getPendingConcept(rel.source_ref));
      const targetReady =
        rel.target_ref_kind === "concept" ||
        isPendingDraftReadyToConfirm(this.store.getPendingConcept(rel.target_ref));
      items.push({
        ...rel,
        source_ready_to_confirm: sourceReady,
        target_ready_to_confirm: targetReady,
      });
    }
    return { items, total: items.length };
  }

  /** 读通道：指定概念的候选关系（概念详情待审区数据源）。 */
  listPendingRelationsForConcept(conceptId: string, actor?: ActorFilter) {
    return enrichPendingRelationsWithEndpointAuthors(
      this.store,
      this.store
        .listPendingRelations(actor)
        .filter(
          (rel) =>
            (rel.source_ref_kind === "concept" && rel.source_ref === conceptId) ||
            (rel.target_ref_kind === "concept" && rel.target_ref === conceptId),
        ),
    );
  }

  /** 读通道：指定概念的待审 Wiki 草稿（概念详情预览区数据源）。 */
  getWikiDraftForConcept(conceptId: string) {
    return this.store.getWikiDraftByConcept(conceptId);
  }
}

function assertLocalOwner(auth: AuthContext): void {
  assertWriteRole(auth);
}
