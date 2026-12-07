import {
  type AuthContext,
  type ChangeProposal,
  CheesesError,
  type ListProposalsQuery,
  type ListProposalsResponse,
  type PendingConcept,
} from "@cheeses/shared";
import { canAccessPendingCandidate, isStewardForDomains } from "../../core/action-factory.js";
import {
  type CollabSqliteEngine,
  getChangeProposalById,
  listChangeProposals,
} from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { resolveTargetDomainIds } from "./proposal-execution.js";

/**
 * 协同待办与变更提案队列服务（ADR-088 / ADR-094 / 契约 07 §4.2–§4.3）：
 * - `scope=mine`：当前用户提交的 `ChangeProposal` + 本人归属文档的 `pending` 候选；
 * - `scope=steward_queue`：当前用户作为 Steward 所属域的待审 `ChangeProposal`
 *   （若某域无 Steward 且当前用户为 Owner 则由 Owner 兜底）；
 * - 严守 `ADR-094`：`pending` 候选仅作者本人与 Owner 可见，绝不进他人 Steward 队列。
 */
export class TriageQueueService {
  private readonly store: ReadModelStore;
  private readonly collab: CollabSqliteEngine;

  constructor(store: ReadModelStore, collab: CollabSqliteEngine) {
    this.store = store;
    this.collab = collab;
  }

  private assertUserAuth(auth: AuthContext) {
    if (auth.kind === "anonymous") {
      throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
    }
    if (auth.kind !== "user") {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份无权访问治理待办队列。");
    }
    return auth;
  }

  private canUserReviewProposal(
    user: Extract<AuthContext, { kind: "user" }>,
    proposal: ChangeProposal,
  ): boolean {
    if (user.system_role === "owner") return true;
    const domains = this.store.getOntology().domains;
    const targetDomainIds = resolveTargetDomainIds(
      this.store,
      proposal.target_kind,
      proposal.target_id,
      proposal.patch_payload,
      proposal.base_snapshot,
    );
    return isStewardForDomains(user, targetDomainIds, domains);
  }

  listProposals(auth: AuthContext, query: ListProposalsQuery): ListProposalsResponse {
    const user = this.assertUserAuth(auth);

    const filterVisible = (list: ChangeProposal[], scope: "mine" | "steward_queue") =>
      scope === "mine" ? list : list.filter((p) => this.canUserReviewProposal(user, p));

    const items = filterVisible(
      listChangeProposals(this.collab, {
        scope: query.scope,
        userId: user.user_id,
        isOwner: true,
        status: query.status,
      }),
      query.scope,
    );

    const pendingMineCount = listChangeProposals(this.collab, {
      scope: "mine",
      userId: user.user_id,
      status: "pending",
    }).length;

    const pendingStewardCount = filterVisible(
      listChangeProposals(this.collab, {
        scope: "steward_queue",
        userId: user.user_id,
        isOwner: true,
        status: "pending",
      }),
      "steward_queue",
    ).length;

    return {
      items,
      pending_mine_count: pendingMineCount,
      pending_steward_count: pendingStewardCount,
    };
  }

  getProposalById(auth: AuthContext, proposalId: string): ChangeProposal {
    const user = this.assertUserAuth(auth);
    const proposal = getChangeProposalById(this.collab, proposalId);
    if (!proposal) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的变更申请。");
    }
    const canView =
      user.system_role === "owner" ||
      proposal.submitter_user_id === user.user_id ||
      this.canUserReviewProposal(user, proposal);
    if (!canView) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权查看该变更申请详情。");
    }
    return proposal;
  }

  /**
   * 严守 `ADR-094`：仅返回当前用户本人归属文档的 `pending` 候选（Owner 可见全量）。
   */
  listMyPendingCandidates(auth: AuthContext): PendingConcept[] {
    const user = this.assertUserAuth(auth);
    return this.store
      .listPendingConcepts(user)
      .filter(
        (pending) =>
          canAccessPendingCandidate(user, pending.owner_user_id) &&
          (pending.evidence.length === 0 ||
            pending.evidence.some((ev) => Boolean(this.store.getDocumentById(ev.document_id)))),
      );
  }

  getTriageSummary(auth: AuthContext) {
    const user = this.assertUserAuth(auth);
    const mine = this.listProposals(user, { scope: "mine" });
    const steward = this.listProposals(user, { scope: "steward_queue" });
    const pendingCandidates = this.listMyPendingCandidates(user);
    return {
      pending_candidates: pendingCandidates,
      mine_proposals: mine.items,
      steward_proposals: steward.items,
      pending_mine_count: mine.pending_mine_count,
      pending_steward_count: mine.pending_steward_count,
    };
  }
}
