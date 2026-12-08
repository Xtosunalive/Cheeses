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
  claimPendingProposalForApprove,
  getChangeProposalById,
  insertChangeProposal,
  releaseClaimedProposal,
  updateChangeProposalStatus,
} from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { findRiskPolicyByActionId } from "../../core/risk-policy.js";
import { routeCrossAuthorSynonymClusterProposals } from "./cross-user-routing.js";
import { expireStaleProposalsWithAudit } from "./lifecycle-expiry.js";
import {
  assertGovernanceUserAuth,
  commitGovernanceTx,
  executeApprovedProposal,
  markProposalSupersededTx,
  resolveTargetDomainIds,
} from "./proposal-execution.js";
import { formatProposalActionLabel } from "./proposal-labels.js";
import {
  assertProposalPending,
  getConceptBaseSnapshotFromCollab,
  validateProposalPatchPayload,
} from "./proposal-payload-validator.js";

/**
 * 变更提案全生命周期服务（ADR-088 / ADR-091 / 契约 07 §4.2–§4.3）：
 * - 创建提案（冲突一键转提案 & L3 受控自动转提案）；
 * - Steward / Owner 单签审批（含基线兼容性校验与 3-Way 合并，冲突自动标 `superseded` 返 409）、驳回与撤回；
 * - 单事务落库 `change_proposals` + `activity_events` + `system_change_cursors` + `hash_audit_entries`；
 * - v2.1 M19（契约 `06 §5.6`）：approve / reject / withdraw 裁决前惰性过期判定——超龄
 *   `pending` 提案先置 `expired`，再沿既有 `assertProposalPending` 返 409 `PROPOSAL_INVALID_STATE`。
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

  /** M18（R18/AC-R18-01）：跨作者 Stage 2 归并 → 路由 Steward 提案（幂等，返回新建数）。 */
  routeCrossAuthorSynonymClusters(auth: AuthContext): number {
    return routeCrossAuthorSynonymClusterProposals({
      store: this.store,
      collab: this.collab,
      auth,
      createProposal: (input) => this.createProposal(input, auth),
    });
  }

  txCommit(params: Parameters<typeof commitGovernanceTx>[2]): void {
    commitGovernanceTx(this.collab, this.auditChain, params);
  }

  getConceptBaseSnapshot(conceptId: string, fileSha256: string) {
    return getConceptBaseSnapshotFromCollab(this.collab, conceptId, fileSha256);
  }

  createProposal(input: CreateChangeProposalRequest, auth: AuthContext): ChangeProposal {
    const user = assertGovernanceUserAuth(auth);
    const { action_id, target_id, patch_payload } = input;
    validateProposalPatchPayload(this.store, action_id, target_id, patch_payload, user);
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
      detailSummary: `创建变更申请 ${input.action_id} -> ${input.target_kind}:${input.target_id}`,
      activity: {
        targetKind: input.target_kind,
        targetId: input.target_id,
        eventType: "proposal.created",
        summary: `提交变更申请：${formatProposalActionLabel(input.action_id)}`,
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
    const user = assertGovernanceUserAuth(auth);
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

    if (!isCurrentSteward) {
      throw new CheesesError(
        403,
        "ROLE_FORBIDDEN",
        "仅目标知识域 Steward 或系统所有者可审批该变更申请。",
      );
    }
  }

  async approveProposal(
    proposalId: string,
    input: ReviewProposalRequest,
    auth: AuthContext,
  ): Promise<ProposalActionResponse> {
    const user = assertGovernanceUserAuth(auth);
    // v2.1 M19：裁决前惰性过期判定（幂等；实际回收时补 lifecycle.sweep 审计）。
    expireStaleProposalsWithAudit(this.collab, this.auditChain);
    const proposal = getChangeProposalById(this.collab, proposalId);
    if (!proposal) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的变更申请。");
    }
    assertProposalPending(proposal);
    this.assertCanReviewProposal(user, proposal);

    if (!claimPendingProposalForApprove(this.collab, proposalId, user.user_id)) {
      const latest = getChangeProposalById(this.collab, proposalId);
      if (latest) {
        assertProposalPending(latest);
      }
      throw new CheesesError(
        409,
        "CONFLICT_DISK_MODIFIED",
        "该申请正在被其他审批人处理，请刷新重试。",
      );
    }

    let executionOutcome: Awaited<ReturnType<typeof executeApprovedProposal>>;
    try {
      executionOutcome = await executeApprovedProposal(this.store, this.command, proposal, user);
    } catch (err) {
      if (err instanceof CheesesError && (err.status === 409 || err.status === 404)) {
        markProposalSupersededTx(
          this.collab,
          this.auditChain,
          user,
          proposal,
          err.message,
          updateChangeProposalStatus,
        );
        throw new CheesesError(
          409,
          "PROPOSAL_SUPERSEDED",
          "目标对象自申请创建后已发生不兼容变更，申请已自动标记为过期，请基于最新版本重新发起。",
          {
            details: [
              { field: "base_file_sha256", rule: "PROPOSAL_SUPERSEDED", message: err.message },
            ],
            remediation: "请刷新目标最新状态后重新提交变更。",
          },
        );
      }
      releaseClaimedProposal(this.collab, proposalId);
      throw err;
    }

    let updated!: ChangeProposal;
    this.txCommit({
      auth: user,
      actionId: "governance.proposal_approve",
      riskTier: "L3",
      proposalId,
      outcome: "ok",
      detailSummary: `批准变更申请 ${proposalId} (${proposal.action_id})`,
      activity: {
        targetKind: proposal.target_kind,
        targetId: proposal.target_id,
        eventType: "proposal.approved",
        summary: `批准变更申请：${formatProposalActionLabel(proposal.action_id)}`,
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
              summary: "审批触发 3-Way 自动合并落盘",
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
    const user = assertGovernanceUserAuth(params.auth);
    // v2.1 M19：驳回 / 撤回裁决前惰性过期判定（与 approve 同口径）。
    expireStaleProposalsWithAudit(this.collab, this.auditChain);
    const proposal = getChangeProposalById(this.collab, params.proposalId);
    if (!proposal) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的变更申请。");
    }
    assertProposalPending(proposal);

    if (params.requireSubmitterOnly) {
      if (proposal.submitter_user_id !== user.user_id && user.system_role !== "owner") {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "仅申请人本人或系统所有者可撤回该申请。");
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
      summary: "驳回变更申请",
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
      summary: "撤回变更申请",
      comment: input.comment ?? "",
      auth,
      requireSubmitterOnly: true,
    });
  }
}
