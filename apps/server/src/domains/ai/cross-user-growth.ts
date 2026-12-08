import type { CreateChangeProposalRequest, PendingConcept, PendingRelation } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * Stage 2 跨人网络效应解析（v2.0 M18 / R18 / AC-R18-01 / ADR-091 `D5`，**零假边红线**）：
 * - 本模块是**纯只读解析 + 出处标注构建器**：识别「跨作者」的既有 Stage 2 产物
 *   （同义归并组、语义候选关系）并构建带双方作者/部门出处的治理提案输入，
 *   **绝不生成任何基于共现推导的边**、绝不写库（确认前图谱严格 0 渲染机制不动）；
 * - 跨作者同义归并 → 经 `domains/governance`（ChangeProposalService 既有
 *   `cluster.accept` 转提案路径）路由 Steward 提案，严禁绕开；
 * - 跨作者语义候选关系 → 仅在既有 `pending_relation` 上叠加双端作者出处标注推审
 *   （转 202 提案时嵌入 base_snapshot，展示部门标签由前端联表 org users 消歧）。
 */

interface CrossAuthorSynonymCluster {
  readonly cluster_id: string;
  readonly target_mode: "merge_pending" | "attach_certified";
  readonly primary_key: string;
  readonly primary_name: string;
  readonly member_names: readonly string[];
  /** 归并组涉的全部作者（≥2 即跨作者；按证据归属文档推导，去重保序）。 */
  readonly author_user_ids: readonly string[];
}

interface PendingRelationEndpointProvenance {
  readonly ref_kind: "concept" | "pending";
  readonly ref: string;
  readonly name: string;
  readonly author_user_id: string | null;
}

export interface PendingRelationCrossUserProvenance {
  readonly source: PendingRelationEndpointProvenance;
  readonly target: PendingRelationEndpointProvenance;
  readonly cross_author: boolean;
  readonly author_user_ids: readonly string[];
}

/** 候选归属作者（与 core 投影同一确定性口径：归属作者列优先，回落证据首个有归属文档）。 */
function resolvePendingAuthorUserId(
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

function uniqueInOrder(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/**
 * 识别跨作者 Stage 2 同义归并组（只读）：**主词候选 + 全部次词候选**的证据归属作者
 * 集合 ≥2 个不同用户即跨作者（DEF-2 修复：primary 候选归属作者必须并入——「成员 A
 * 文档词形为主词、成员 B 文档词形为次词」正是剧本 21① 的最常见两词跨作者形态，
 * 仅取次词侧会恒判非跨作者而漏路由）；`attach_certified` 时目标已确认概念创建者
 * 一并计入作者集合（既有行为保持）。
 */
export function collectCrossAuthorSynonymClusters(
  store: Pick<
    ReadModelStore,
    "listSynonymClusters" | "getPendingConcept" | "getConceptById" | "getDocumentById"
  >,
): CrossAuthorSynonymCluster[] {
  const results: CrossAuthorSynonymCluster[] = [];
  for (const cluster of store.listSynonymClusters()) {
    // 主词 + 次词全量参与归属作者判定（按 pending_key 去重，主词可能同时登记在次词列表）
    const pendingByKey = new Map<string, PendingConcept>();
    const resolvePending = (key: string): PendingConcept | undefined => {
      const cached = pendingByKey.get(key);
      if (cached) {
        return cached;
      }
      const row = store.getPendingConcept(key);
      if (row) {
        pendingByKey.set(key, row);
      }
      return row;
    };
    const primaryPending = resolvePending(cluster.primary_key);
    const memberPendings = [
      ...(primaryPending ? [primaryPending] : []),
      ...cluster.member_pending_keys
        .map(resolvePending)
        .filter((row): row is PendingConcept => row !== undefined),
    ];
    if (memberPendings.length === 0) {
      continue;
    }
    const authorIds = uniqueInOrder([
      ...memberPendings.map((pending) => resolvePendingAuthorUserId(store, pending)),
    ]);
    if (cluster.target_mode === "attach_certified") {
      const target = store.getConceptById(cluster.primary_key)?.concept;
      if (target?.created_by_user_id) {
        authorIds.push(target.created_by_user_id);
      }
    }
    const deduped = uniqueInOrder(authorIds);
    if (deduped.length < 2) {
      continue;
    }
    results.push({
      cluster_id: cluster.cluster_id,
      target_mode: cluster.target_mode,
      primary_key: cluster.primary_key,
      primary_name:
        primaryPending?.name ??
        store.getConceptById(cluster.primary_key)?.concept.name ??
        cluster.primary_key,
      member_names: memberPendings.map((pending) => pending.name),
      author_user_ids: deduped,
    });
  }
  return results;
}

/**
 * 构建跨作者归并组的 Steward 提案输入（复用既有 `cluster.accept` 动作契约：
 * patch_payload 即 `ClusterAcceptRequest` 严格形态——治理载荷校验器按 shared Schema
 * strictObject 校验，严禁夹带额外键；双方作者/部门出处标注嵌入 base_snapshot：
 * - `author_user_ids: string[]`（双端作者 user_id，去重保序，前端平铺消费键）；
 * - `cross_user_provenance`（富形态：authors[] 含 display_label、primary_name 等）。
 * 审批执行仍走既有 `command.acceptCluster`，绝不旁路。
 */
export function buildCrossAuthorClusterProposalInput(
  store: Pick<ReadModelStore, "getConceptById">,
  cluster: CrossAuthorSynonymCluster,
  authorLabels: Readonly<Record<string, string | null>>,
): CreateChangeProposalRequest {
  const attachTarget =
    cluster.target_mode === "attach_certified"
      ? store.getConceptById(cluster.primary_key)
      : undefined;
  return {
    target_kind: "cluster",
    target_id: cluster.cluster_id,
    action_id: "cluster.accept",
    base_file_sha256: "",
    base_snapshot: {
      author_user_ids: [...cluster.author_user_ids],
      cross_user_provenance: {
        cross_author: true,
        routed_by: "stage2_discovery",
        authors: cluster.author_user_ids.map((userId) => ({
          user_id: userId,
          display_label: authorLabels[userId] ?? null,
        })),
        primary_name: cluster.primary_name,
        member_names: [...cluster.member_names],
      },
    },
    patch_payload: {
      mode: cluster.target_mode,
      // attach_certified 以路由时磁盘指纹做 CAS：概念页若在审批前再变更，审批执行按
      // 既有 409→superseded 语义过期，绝不覆盖手改内容
      ...(attachTarget ? { expected_file_sha256: attachTarget.file_sha256 } : {}),
    },
    conflict_fields: [],
  };
}

/** 端点归属作者：pending 候选按候选归属推导；已确认概念按创建者（缺省 null）。 */
function endpointAuthorUserId(
  store: Pick<ReadModelStore, "getPendingConcept" | "getConceptById" | "getDocumentById">,
  refKind: "concept" | "pending",
  ref: string,
): string | null {
  if (refKind === "pending") {
    const pending = store.getPendingConcept(ref);
    return pending ? resolvePendingAuthorUserId(store, pending) : null;
  }
  const concept = store.getConceptById(ref)?.concept;
  return concept?.created_by_user_id ?? null;
}

/**
 * 解析既有 Stage 2 语义候选关系的双端作者出处（只读）：零假边——只对已存在的
 * `pending_relation` 做标注解析，绝不推导/新增边。
 */
export function resolvePendingRelationCrossUserProvenance(
  store: Pick<ReadModelStore, "getPendingConcept" | "getConceptById" | "getDocumentById">,
  relation: PendingRelation,
): PendingRelationCrossUserProvenance {
  const source: PendingRelationEndpointProvenance = {
    ref_kind: relation.source_ref_kind,
    ref: relation.source_ref,
    name: relation.source_name,
    author_user_id: endpointAuthorUserId(store, relation.source_ref_kind, relation.source_ref),
  };
  const target: PendingRelationEndpointProvenance = {
    ref_kind: relation.target_ref_kind,
    ref: relation.target_ref,
    name: relation.target_name,
    author_user_id: endpointAuthorUserId(store, relation.target_ref_kind, relation.target_ref),
  };
  const authorIds = uniqueInOrder([source.author_user_id, target.author_user_id]);
  return {
    source,
    target,
    cross_author: authorIds.length >= 2,
    author_user_ids: authorIds,
  };
}

/**
 * 跨作者候选关系转 Steward 申请（202 推审）时的 base_snapshot 出处标注；非跨作者
 * 返回空对象（保持既有提案形态不变）。
 */
export function buildRelationProvenanceBaseSnapshot(
  provenance: PendingRelationCrossUserProvenance,
): Record<string, unknown> {
  if (!provenance.cross_author) {
    return {};
  }
  return {
    cross_user_provenance: {
      cross_author: true,
      source: provenance.source,
      target: provenance.target,
      author_user_ids: [...provenance.author_user_ids],
    },
  };
}
