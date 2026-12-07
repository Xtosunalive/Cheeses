import crypto from "node:crypto";
import {
  type AuthContext,
  type ChangeProposal,
  CheesesError,
  type CreateChangeProposalRequest,
  type ProposalActionResponse,
  type ProposalStatus,
  type ReviewProposalRequest,
  getActorUserId,
} from "@cheeses/shared";
import { isStewardForDomains, resolveStewardAssignees } from "../../core/action-factory.js";
import type { AuditChainManager } from "../../core/audit-chain.js";
import {
  type CollabSqliteEngine,
  getChangeProposalById,
  insertChangeProposal,
  updateChangeProposalStatus,
} from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { findRiskPolicyByActionId } from "../../core/risk-policy.js";
import {
  commitGovernanceTx,
  executeApprovedProposal,
  formatProposalActionLabel,
  resolveTargetDomainIds,
} from "./proposal-execution.js";

/**
 * 变更提案全生命周期服务（ADR-088 / ADR-091 / 契约 07 §4.2–§4.3）：
 * - 创建提案（冲突一键转提案 & L3 受控自动转提案）；
 * - Steward / Owner 单签审批（含基线兼容性校验与 3-Way 合并，冲突自动标 `superseded` 返 409）；
 * - 驳回与撤回；
 * - 单事务落库 `change_proposals` + `activity_events` + `system_change_cursors` + `hash_audit_entries`。
 */
export class ChangeProposalService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly collab: CollabSqliteEngine;
  private readonly auditChain: AuditChainManager;

  constructor(
    store: ReadModelStore,
    command: CommandService,
    collab: CollabSqliteEngine,
    auditChain: AuditChainManager,
  ) {
    this.store = store;
    this.command = command;
    this.collab = collab;
    this.auditChain = auditChain;
  }

  private assertUserAuth(auth: AuthContext) {
    if (auth.kind === "anonymous") {
      throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
    }
    if (auth.kind !== "user") {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份无权操作变更提案。");
    }
    return auth;
  }

  private txCommit(params: Parameters<typeof commitGovernanceTx>[2]): void {
    commitGovernanceTx(this.collab, this.auditChain, params);
  }

  createProposal(input: CreateChangeProposalRequest, auth: AuthContext): ChangeProposal {
    const user = this.assertUserAuth(auth);
    const domains = this.store.getOntology().domains;
    const targetDomainIds = resolveTargetDomainIds(
      this.store,
      input.target_kind,
      input.target_id,
      input.patch_payload,
      input.base_snapshot,
    );
    // 无 Steward 时回落空数组，由 Owner 在 steward_queue 与审批门禁兜底
    const assigneeStewardIds = resolveStewardAssignees(targetDomainIds, domains, []);
    const policy = findRiskPolicyByActionId(input.action_id);
    const riskTier = policy?.risk_tier ?? "L2";

    let baseFileSha256 = input.base_file_sha256 ?? "";
    let baseSnapshot = input.base_snapshot ?? {};
    if (input.target_kind === "concept") {
      const runtime = this.store.getConceptById(input.target_id);
      if (runtime && !baseFileSha256) {
        baseFileSha256 = runtime.file_sha256;
      }
      if (Object.keys(baseSnapshot).length === 0) {
        if (baseFileSha256) {
          const revJson = this.collab.getConceptRevisionBySha(input.target_id, baseFileSha256);
          if (revJson) {
            try {
              baseSnapshot = JSON.parse(revJson) as Record<string, unknown>;
            } catch {
              baseSnapshot = {};
            }
          }
        }
        if (Object.keys(baseSnapshot).length === 0 && runtime) {
          baseSnapshot = runtime.concept as unknown as Record<string, unknown>;
        }
      }
    }

    const proposalId = crypto.randomUUID();
    let created!: ChangeProposal;

    this.txCommit({
      auth: user,
      actionId: "governance.proposal_create",
      riskTier,
      proposalId,
      outcome: "ok",
      detailSummary: `创建变更提案 ${input.action_id} -> ${input.target_kind}:${input.target_id}`,
      activity: {
        targetKind: input.target_kind,
        targetId: input.target_id,
        eventType: "proposal.created",
        summary: `提交变更提案：${formatProposalActionLabel(input.action_id)}`,
        payload: {
          proposal_id: proposalId,
          action_id: input.action_id,
          risk_tier: riskTier,
          assignee_steward_ids: assigneeStewardIds,
        },
      },
      beforeCommit: (now) => {
        created = insertChangeProposal(this.collab, {
          proposalId,
          targetKind: input.target_kind,
          targetId: input.target_id,
          actionId: input.action_id,
          riskTier,
          submitterUserId: user.user_id,
          assigneeStewardIds,
          baseFileSha256,
          baseSnapshot,
          patchPayload: input.patch_payload,
          conflictFields: input.conflict_fields ?? [],
          reviewComment: input.comment ?? "",
          createdAt: now,
        });
      },
    });

    return created;
  }

  private assertCanReviewProposal(auth: AuthContext, proposal: ChangeProposal): void {
    const user = this.assertUserAuth(auth);
    if (user.system_role === "owner") return;

    const domains = this.store.getOntology().domains;
    const currentDomainIds = resolveTargetDomainIds(
      this.store,
      proposal.target_kind,
      proposal.target_id,
      proposal.patch_payload,
      proposal.base_snapshot,
    );
    const isCurrentSteward = isStewardForDomains(user, currentDomainIds, domains);
    const isAssignedSteward = proposal.assignee_steward_ids.includes(user.user_id);

    if (!isCurrentSteward && !isAssignedSteward) {
      throw new CheesesError(
        403,
        "ROLE_FORBIDDEN",
        "仅目标知识域 Steward 或系统所有者可审批该提案。",
      );
    }
  }

  private assertProposalPending(proposal: ChangeProposal): void {
    if (proposal.status === "superseded") {
      throw new CheesesError(409, "PROPOSAL_SUPERSEDED", "该提案已因基线过期失效，无法重复处理。");
    }
    if (proposal.status !== "pending") {
      throw new CheesesError(
        409,
        "CONFLICT_DISK_MODIFIED",
        `提案当前状态为 ${proposal.status}，无法重复操作。`,
      );
    }
  }

  private markProposalSuperseded(
    auth: AuthContext,
    proposal: ChangeProposal,
    reason: string,
  ): void {
    this.txCommit({
      auth,
      actionId: "governance.proposal_approve",
      riskTier: "L3",
      proposalId: proposal.proposal_id,
      outcome: "superseded",
      detailSummary: `提案基线过期自动标为 superseded：${proposal.proposal_id}`,
      activity: {
        targetKind: proposal.target_kind,
        targetId: proposal.target_id,
        eventType: "proposal.superseded",
        summary: "基线变更冲突，提案自动标记为已过期",
        payload: { proposal_id: proposal.proposal_id, reason },
      },
      beforeCommit: (now) => {
        updateChangeProposalStatus(this.collab, {
          proposalId: proposal.proposal_id,
          status: "superseded",
          reviewerUserId: getActorUserId(auth),
          reviewComment: reason,
          resolvedAt: now,
        });
      },
    });
  }

  async approveProposal(
    proposalId: string,
    input: ReviewProposalRequest,
    auth: AuthContext,
  ): Promise<ProposalActionResponse> {
    const user = this.assertUserAuth(auth);
    const proposal = getChangeProposalById(this.collab, proposalId);
    if (!proposal) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的变更提案。");
    }
    this.assertProposalPending(proposal);
    this.assertCanReviewProposal(user, proposal);

    let executionOutcome: Awaited<ReturnType<typeof executeApprovedProposal>>;
    try {
      executionOutcome = await executeApprovedProposal(this.store, this.command, proposal, user);
    } catch (err) {
      if (err instanceof CheesesError && (err.status === 409 || err.status === 404)) {
        this.markProposalSuperseded(user, proposal, err.message);
        throw new CheesesError(
          409,
          "PROPOSAL_SUPERSEDED",
          "目标对象自提案创建后已发生不兼容变更，提案已自动标记为过期（superseded），请基于最新版本重新发起。",
          {
            details: [
              { field: "base_file_sha256", rule: "PROPOSAL_SUPERSEDED", message: err.message },
            ],
            remediation: "请刷新目标最新状态后重新提交变更。",
          },
        );
      }
      throw err;
    }

    let updated!: ChangeProposal;
    this.txCommit({
      auth: user,
      actionId: "governance.proposal_approve",
      riskTier: "L3",
      proposalId,
      outcome: "ok",
      detailSummary: `批准变更提案 ${proposalId} (${proposal.action_id})`,
      activity: {
        targetKind: proposal.target_kind,
        targetId: proposal.target_id,
        eventType: "proposal.approved",
        summary: `批准变更提案：${formatProposalActionLabel(proposal.action_id)}`,
        payload: {
          proposal_id: proposalId,
          comment: input.comment ?? "",
          merged_from_stale_base: executionOutcome.mergedFromStaleBase,
        },
      },
      ...(executionOutcome.mergedFromStaleBase && executionOutcome.writeResponse
        ? {
            extraActivity: {
              targetKind: "concept",
              targetId: executionOutcome.writeResponse.concept.id,
              eventType: "concept.merged",
              summary: "提案审批触发 3-Way 自动合并落盘",
              payload: {
                proposal_id: proposalId,
                file_sha256: executionOutcome.writeResponse.file_sha256,
              },
            },
          }
        : {}),
      beforeCommit: (now) => {
        updated = updateChangeProposalStatus(this.collab, {
          proposalId,
          status: "approved",
          reviewerUserId: user.user_id,
          reviewComment: input.comment ?? "",
          resolvedAt: now,
        })!;
      },
    });

    return {
      proposal: updated,
      ...(executionOutcome.writeResponse
        ? {
            applied_concept: executionOutcome.writeResponse.concept,
            file_sha256: executionOutcome.writeResponse.file_sha256,
            ontology_version: executionOutcome.writeResponse.ontology_version,
          }
        : {}),
    };
  }

  private resolveNonApprovedProposal(params: {
    readonly proposalId: string;
    readonly nextStatus: Extract<ProposalStatus, "rejected" | "withdrawn">;
    readonly actionId: string;
    readonly riskTier: "L1" | "L3";
    readonly eventType: "proposal.rejected" | "proposal.withdrawn";
    readonly summary: string;
    readonly comment: string;
    readonly auth: AuthContext;
    readonly requireSubmitterOnly?: boolean;
  }): ProposalActionResponse {
    const user = this.assertUserAuth(params.auth);
    const proposal = getChangeProposalById(this.collab, params.proposalId);
    if (!proposal) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的变更提案。");
    }
    this.assertProposalPending(proposal);

    if (params.requireSubmitterOnly) {
      if (proposal.submitter_user_id !== user.user_id && user.system_role !== "owner") {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "仅提案提交人本人或系统所有者可撤回该提案。");
      }
    } else {
      this.assertCanReviewProposal(user, proposal);
    }

    let updated!: ChangeProposal;
    this.txCommit({
      auth: user,
      actionId: params.actionId,
      riskTier: params.riskTier,
      proposalId: params.proposalId,
      outcome: "ok",
      detailSummary: `${params.summary} ${params.proposalId}`,
      activity: {
        targetKind: proposal.target_kind,
        targetId: proposal.target_id,
        eventType: params.eventType,
        summary: params.summary,
        payload: { proposal_id: params.proposalId, comment: params.comment },
      },
      beforeCommit: (now) => {
        updated = updateChangeProposalStatus(this.collab, {
          proposalId: params.proposalId,
          status: params.nextStatus,
          reviewerUserId: user.user_id,
          reviewComment: params.comment,
          resolvedAt: now,
        })!;
      },
    });

    return { proposal: updated };
  }

  rejectProposal(
    proposalId: string,
    input: ReviewProposalRequest,
    auth: AuthContext,
  ): ProposalActionResponse {
    return this.resolveNonApprovedProposal({
      proposalId,
      nextStatus: "rejected",
      actionId: "governance.proposal_reject",
      riskTier: "L3",
      eventType: "proposal.rejected",
      summary: "驳回变更提案",
      comment: input.comment ?? "",
      auth,
    });
  }

  withdrawProposal(
    proposalId: string,
    input: ReviewProposalRequest,
    auth: AuthContext,
  ): ProposalActionResponse {
    return this.resolveNonApprovedProposal({
      proposalId,
      nextStatus: "withdrawn",
      actionId: "governance.proposal_withdraw",
      riskTier: "L1",
      eventType: "proposal.withdrawn",
      summary: "撤回变更提案",
      comment: input.comment ?? "",
      auth,
      requireSubmitterOnly: true,
    });
  }
}
