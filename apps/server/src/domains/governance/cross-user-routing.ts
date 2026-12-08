import type { AuthContext, ChangeProposal, CreateChangeProposalRequest } from "@cheeses/shared";
import { type CollabSqliteEngine, listChangeProposals } from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  buildCrossAuthorClusterProposalInput,
  collectCrossAuthorSynonymClusters,
} from "../ai/index.js";
import { readOrgUserDirectory } from "../ai/index.js";

/**
 * Stage 2 跨作者同义归并 → Steward 提案路由（v2.0 M18 / R18 / AC-R18-01）：
 * 复用既有 governance `ChangeProposalService.createProposal` 同一机制（同一
 * `change_proposals` 表、同一审批/执行链），把跨作者的 Stage 2 同义归并组转成
 * `cluster.accept` 提案派单目标域 Steward（无 Steward 回落 Owner），并在提案
 * `base_snapshot.cross_user_provenance` 标注双方作者与部门展示标签；绝不旁路
 * 自建队列、绝不直接采纳（审阅前图谱 0 渲染）。幂等：同一归并组存在 pending
 * 提案时不重复建单。
 */
export function routeCrossAuthorSynonymClusterProposals(deps: {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly auth: AuthContext;
  /** 既有提案机制唯一入口（ChangeProposalService.createProposal 同一事务/审计/活动流）。 */
  readonly createProposal: (input: CreateChangeProposalRequest) => ChangeProposal;
}): number {
  const clusters = collectCrossAuthorSynonymClusters(deps.store);
  if (clusters.length === 0) {
    return 0;
  }
  const routedClusterIds = new Set(
    listChangeProposals(deps.collab, {
      scope: "steward_queue",
      userId: deps.auth.kind === "user" ? deps.auth.user_id : "",
      isOwner: true,
      status: "pending",
    })
      .filter(
        (proposal) => proposal.target_kind === "cluster" && proposal.action_id === "cluster.accept",
      )
      .map((proposal) => proposal.target_id),
  );
  const directory = readOrgUserDirectory(deps.collab);
  let created = 0;
  for (const cluster of clusters) {
    if (routedClusterIds.has(cluster.cluster_id)) {
      continue;
    }
    const authorLabels: Record<string, string | null> = {};
    for (const userId of cluster.author_user_ids) {
      authorLabels[userId] = directory.displayLabelOf(userId);
    }
    deps.createProposal(buildCrossAuthorClusterProposalInput(deps.store, cluster, authorLabels));
    created += 1;
  }
  return created;
}
