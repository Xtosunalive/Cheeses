import type { ConceptSynonymClusterView, PendingConcept, PendingRelation } from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * 概念详情跨人投影辅助（v2.0 M18 / 契约 07 §4.1 Tab 2「术语」与 Tab 4「关系图谱」）：
 * - 纯只读、零假边、严守 ADR-094 作者隔离（不跨领域深导 domains/ai）；
 * - `enrichPendingRelationsWithEndpointAuthors`：为候选关系补齐双端端点作者 user_id
 *   （已确认概念取 `created_by_user_id`，待确认候选取 `owner_user_id` 回落证据文档作者）；
 * - `listConceptSynonymClustersForDetail`：筛选挂载到本已确认概念的 `attach_certified`
 *   同义归并组，输出脱敏视图（仅词名、理由、作者 ID 列表与待审提案 ID，零他人原文路径）。
 */

function resolvePendingAuthor(
  store: Pick<ReadModelStore, "getDocumentById">,
  pending: PendingConcept,
): string | null {
  if (pending.owner_user_id) {
    return pending.owner_user_id;
  }
  for (const ev of pending.evidence) {
    const author = store.getDocumentById(ev.document_id)?.document.author_user_id;
    if (author) {
      return author;
    }
  }
  return null;
}

function resolveEndpointAuthor(
  store: Pick<ReadModelStore, "getPendingConcept" | "getConceptById" | "getDocumentById">,
  refKind: "concept" | "pending",
  ref: string,
): string | null {
  if (refKind === "pending") {
    const pending = store.getPendingConcept(ref);
    return pending ? resolvePendingAuthor(store, pending) : null;
  }
  return store.getConceptById(ref)?.concept.created_by_user_id ?? null;
}

export function enrichPendingRelationsWithEndpointAuthors<T extends PendingRelation>(
  store: Pick<ReadModelStore, "getPendingConcept" | "getConceptById" | "getDocumentById">,
  relations: readonly T[],
): T[] {
  return relations.map((rel) => ({
    ...rel,
    source_author_user_id: resolveEndpointAuthor(store, rel.source_ref_kind, rel.source_ref),
    target_author_user_id: resolveEndpointAuthor(store, rel.target_ref_kind, rel.target_ref),
  }));
}

export function listPendingRelationsForConceptDetail(
  store: Pick<
    ReadModelStore,
    "listPendingRelations" | "getPendingConcept" | "getConceptById" | "getDocumentById"
  >,
  conceptId: string,
  actor?: ActorFilter,
): PendingRelation[] {
  return enrichPendingRelationsWithEndpointAuthors(
    store,
    store
      .listPendingRelations(actor)
      .filter(
        (rel) =>
          (rel.source_ref_kind === "concept" && rel.source_ref === conceptId) ||
          (rel.target_ref_kind === "concept" && rel.target_ref === conceptId),
      ),
  );
}

function findPendingClusterProposalId(
  collab: CollabSqliteEngine | undefined,
  clusterId: string,
): string | null {
  if (!collab) {
    return null;
  }
  const row = collab.db
    .prepare(
      "SELECT proposal_id FROM change_proposals WHERE target_kind = 'cluster' AND target_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    )
    .get(clusterId) as { proposal_id: string } | undefined;
  return row?.proposal_id ?? null;
}

export function listConceptSynonymClustersForDetail(
  store: Pick<
    ReadModelStore,
    "listSynonymClusters" | "getPendingConcept" | "getConceptById" | "getDocumentById"
  >,
  collab: CollabSqliteEngine | undefined,
  conceptId: string,
  actor?: ActorFilter,
): ConceptSynonymClusterView[] {
  const targetConcept = store.getConceptById(conceptId)?.concept;
  if (!targetConcept) {
    return [];
  }
  const results: ConceptSynonymClusterView[] = [];
  for (const cluster of store.listSynonymClusters()) {
    if (cluster.target_mode !== "attach_certified" || cluster.primary_key !== conceptId) {
      continue;
    }
    const members = cluster.member_pending_keys
      .map((key) => store.getPendingConcept(key))
      .filter((row): row is PendingConcept => row !== undefined);
    if (members.length === 0) {
      continue;
    }
    const authorIds = [
      ...new Set(
        [
          targetConcept.created_by_user_id ?? null,
          ...members.map((m) => resolvePendingAuthor(store, m)),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const crossAuthor = authorIds.length >= 2;
    // ADR-094：同人归并组仅当成员候选全部对当前用户可见时展示；跨人归并组仅透出脱敏视图（零私有路径）。
    if (!crossAuthor && !members.every((m) => canActorSeeAuthor(actor, m.owner_user_id))) {
      continue;
    }
    const proposalId = findPendingClusterProposalId(collab, cluster.cluster_id);
    results.push({
      cluster_id: cluster.cluster_id,
      target_mode: "attach_certified",
      primary_key: cluster.primary_key,
      member_names: [...new Set(members.map((m) => m.name))],
      rationale: cluster.rationale,
      author_user_ids: authorIds,
      cross_author: crossAuthor,
      ...(proposalId ? { proposal_id: proposalId } : {}),
      created_at: cluster.created_at,
    });
  }
  return results;
}
