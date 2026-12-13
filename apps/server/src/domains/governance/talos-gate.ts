import {
  type AuthContext,
  CheesesError,
  type ClusterAcceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type DiscoveryRunRequest,
  type ProposalQueuedResponse,
  type UpdateConceptRequest,
  type WikiApplyRequest,
} from "@cheeses/shared";
import {
  type RiskDecision,
  canAccessPendingCandidate,
  canDirectExecuteConceptWrite,
  classifyConceptUpdateRisk,
  evaluateRiskAction,
  isStewardForDomains,
} from "../../core/action-factory.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  validateConceptCreateInput,
  validateConceptUpdateInput,
} from "../../core/validator-concept-inputs.js";
import {
  buildRelationProvenanceBaseSnapshot,
  resolvePendingRelationCrossUserProvenance,
} from "../ai/index.js";
import type { ChangeProposalService } from "./change-proposal-service.js";
import {
  assertIncrementalDiscoveryAccess,
  assertPendingEndpointAccessible,
  assertSingleDocDiscoveryAccess,
  assertWikiDraftConsentAccess,
  resolveConceptPairDomains,
} from "./talos-helpers.js";

export type GateResult = { readonly queued: false } | ProposalQueuedResponse;

/**
 * TALOS 写端点风险门面（ADR-088 / ADR-094 / 契约 07 §4.3）：
 * 供 routes 层调用，避免路由直连 core/store 与 CommandService（守 Rule 8 与 200 行薄路由红线）。
 * VAL-09 真身（契约 06 §三）：RBAC/TALOS 风险门——A 档（单人/域内）经 `evaluateRiskAction`
 * 直写 + 审计链，B 档（跨人/跨域）转 Steward 变更申请，C 档系统配置仅 `Owner` 可写
 * （非 `Owner` 返 `403 ROLE_FORBIDDEN`，不走变更申请）。
 */
export class TalosGovernanceGate {
  private readonly store: ReadModelStore;
  private readonly proposals: ChangeProposalService;

  constructor(store: ReadModelStore, proposals: ChangeProposalService) {
    this.store = store;
    this.proposals = proposals;
  }

  private assertUser(auth: AuthContext) {
    if (auth.kind === "anonymous") {
      throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
    }
    if (auth.kind !== "user") {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份没有执行该写操作的权限。");
    }
    return auth;
  }

  private handleDecision(
    decision: RiskDecision,
    createArgs: () => Parameters<ChangeProposalService["createProposal"]>[0],
    auth: AuthContext,
  ): GateResult {
    if (decision.decision === "deny") {
      throw new CheesesError(decision.status, decision.code, decision.message);
    }
    if (decision.decision === "create_proposal") {
      const proposal = this.proposals.createProposal(createArgs(), auth);
      return { queued: true, proposal };
    }
    return { queued: false };
  }

  gateConceptCreate(input: CreateConceptRequest, auth: AuthContext): GateResult {
    const user = this.assertUser(auth);
    validateConceptCreateInput(this.store, input, user);
    const decision = evaluateRiskAction({
      auth: user,
      actionId: "concept.create",
      targetDomainIds: input.domain_ids,
      domains: this.store.getOntology().domains,
    });
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "concept",
        target_id: input.name,
        action_id: "concept.create",
        base_file_sha256: "",
        base_snapshot: {},
        patch_payload: input as unknown as Record<string, unknown>,
        conflict_fields: [],
      }),
      auth,
    );
  }

  gateConceptUpdate(id: string, input: UpdateConceptRequest, auth: AuthContext): GateResult {
    const user = this.assertUser(auth);
    const runtime = this.store.getConceptById(id);
    validateConceptUpdateInput(this.store, input, user, runtime?.concept.name);
    if (!runtime) {
      return { queued: false };
    }
    const baseConcept =
      input.expected_file_sha256 !== runtime.file_sha256
        ? (this.proposals.getConceptBaseSnapshot(id, input.expected_file_sha256) ?? runtime.concept)
        : runtime.concept;
    const riskTier = classifyConceptUpdateRisk(baseConcept, input);
    if (riskTier === "L1") {
      return { queued: false };
    }
    const domains = this.store.getOntology().domains;
    if (canDirectExecuteConceptWrite(user, "L3", runtime.concept.domain_ids, domains)) {
      return { queued: false };
    }
    const proposal = this.proposals.createProposal(
      {
        target_kind: "concept",
        target_id: id,
        action_id: "concept.update_l3",
        base_file_sha256: input.expected_file_sha256,
        base_snapshot: (input.remove_evidence ? baseConcept : runtime.concept) as unknown as Record<
          string,
          unknown
        >,
        patch_payload: input as unknown as Record<string, unknown>,
        conflict_fields: [],
      },
      user,
    );
    return { queued: true, proposal };
  }

  gateWikiApply(id: string, input: WikiApplyRequest, auth: AuthContext): GateResult {
    const runtime = this.store.getConceptById(id);
    if (!runtime) {
      return { queued: false };
    }
    const decision = evaluateRiskAction({
      auth,
      actionId: "concept.wiki_apply",
      targetDomainIds: runtime.concept.domain_ids,
      domains: this.store.getOntology().domains,
    });
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "concept",
        target_id: id,
        action_id: "concept.wiki_apply",
        base_file_sha256: input.base_file_sha256,
        base_snapshot: runtime.concept as unknown as Record<string, unknown>,
        patch_payload: input as unknown as Record<string, unknown>,
        conflict_fields: [],
      }),
      auth,
    );
  }

  gateClusterAccept(clusterId: string, input: ClusterAcceptRequest, auth: AuthContext): GateResult {
    const user = this.assertUser(auth);
    const cluster = this.store.listSynonymClusters().find((c) => c.cluster_id === clusterId);
    const domainSet = new Set<string>();
    let allPendingOwnedByMe = true;
    for (const key of cluster?.member_pending_keys ?? []) {
      const pending = this.store.getPendingConcept(key);
      if (!pending) continue;
      if (!canAccessPendingCandidate(user, pending.owner_user_id)) {
        throw new CheesesError(
          403,
          "ROLE_FORBIDDEN",
          "仅文档归属作者或系统所有者可处理该待确认同义归并组。",
        );
      }
      if (pending.owner_user_id !== user.user_id) allPendingOwnedByMe = false;
      for (const ev of pending.evidence ?? []) {
        for (const d of this.store.getDocumentById(ev.document_id)?.resolved_domain_ids ?? []) {
          domainSet.add(d);
        }
      }
    }
    let targetDomainIds = [...domainSet];
    let isCrossAuthor = !allPendingOwnedByMe;

    const targetConceptId = input.primary_key ?? cluster?.primary_key;
    if (input.mode === "attach_certified" && targetConceptId) {
      const target = this.store.getConceptById(targetConceptId)?.concept;
      if (target) {
        targetDomainIds = [...new Set([...targetDomainIds, ...target.domain_ids])];
        const sameCreator = target.created_by_user_id === user.user_id;
        const sameUpdater =
          !target.updated_by_user_id || target.updated_by_user_id === user.user_id;
        isCrossAuthor = !allPendingOwnedByMe || !sameCreator || !sameUpdater;
      } else {
        isCrossAuthor = true;
      }
    }

    const decision = evaluateRiskAction({
      auth: user,
      actionId: "cluster.accept",
      targetDomainIds,
      domains: this.store.getOntology().domains,
      isCrossAuthor,
    });
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "cluster",
        target_id: clusterId,
        action_id: "cluster.accept",
        base_file_sha256: "",
        base_snapshot: {},
        patch_payload: input as unknown as Record<string, unknown>,
        conflict_fields: [],
      }),
      user,
    );
  }

  /**
   * M18（R18 / AC-R18-01）：Stage 2 跨作者同义归并 → 路由 Steward 提案，复用治理
   * 服务同一提案机制（幂等，同组已有 pending 提案不重建）；返回新建提案数。
   */
  routeCrossAuthorSynonymClusters(auth: AuthContext): number {
    return this.proposals.routeCrossAuthorSynonymClusters(auth);
  }

  private resolveConceptPairDomains(srcId?: string, tgtId?: string): string[] {
    return resolveConceptPairDomains(this.store, srcId, tgtId);
  }

  gateRelationCreate(input: CreateRelationRequest, auth: AuthContext): GateResult {
    const targetDomainIds = this.resolveConceptPairDomains(input.source_id, input.target_id);
    const decision = evaluateRiskAction({
      auth,
      actionId: "relation.create",
      targetDomainIds,
      domains: this.store.getOntology().domains,
    });
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "relation",
        target_id: `${input.source_id}->${input.target_id}`,
        action_id: "relation.create",
        base_file_sha256: "",
        base_snapshot: {},
        patch_payload: input as unknown as Record<string, unknown>,
        conflict_fields: [],
      }),
      auth,
    );
  }

  gateRelationDelete(id: string, auth: AuthContext): GateResult {
    const rel = this.store.getRelationById(id);
    if (!rel) {
      return { queued: false };
    }
    const targetDomainIds = this.resolveConceptPairDomains(rel.source_id, rel.target_id);
    const decision = evaluateRiskAction({
      auth,
      actionId: "relation.delete",
      targetDomainIds,
      domains: this.store.getOntology().domains,
    });
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "relation",
        target_id: id,
        action_id: "relation.delete",
        base_file_sha256: "",
        base_snapshot: {},
        patch_payload: {
          relation_id: id,
          source_id: rel.source_id,
          target_id: rel.target_id,
          relation_type: rel.relation_type,
        },
        conflict_fields: [],
      }),
      auth,
    );
  }

  gatePendingRelationAction(
    pendingRelId: string,
    actionId: "relation.confirm_pending" | "relation.reject_pending",
    payload: Record<string, unknown>,
    auth: AuthContext,
  ): GateResult {
    const user = this.assertUser(auth);
    const pending = this.store.getPendingRelation(pendingRelId);
    if (!pending) {
      return { queued: false };
    }
    assertPendingEndpointAccessible(user, this.store, pending.source_ref_kind, pending.source_ref);
    assertPendingEndpointAccessible(user, this.store, pending.target_ref_kind, pending.target_ref);
    const hasMyPendingEndpoint =
      pending.source_ref_kind === "pending" || pending.target_ref_kind === "pending";
    const allEvidenceOwnedByMe =
      pending.evidence.length > 0 &&
      pending.evidence.every(
        (ev) =>
          this.store.getDocumentById(ev.document_id)?.document.author_user_id === user.user_id,
      );
    const isSelfOwned =
      user.system_role === "owner" || hasMyPendingEndpoint || allEvidenceOwnedByMe;

    const targetDomainIds = this.resolveConceptPairDomains(
      pending.source_ref_kind === "concept" ? pending.source_ref : undefined,
      pending.target_ref_kind === "concept" ? pending.target_ref : undefined,
    );
    const decision = evaluateRiskAction({
      auth: user,
      actionId,
      targetDomainIds,
      domains: this.store.getOntology().domains,
      isSelfOwned,
    });
    // M18（R18 / AC-R18-01）：跨作者候选关系转 Steward 申请（202 推审）时叠加双端
    // 作者出处标注（base_snapshot.cross_user_provenance；非跨作者保持空快照不变）
    const provenanceSnapshot = buildRelationProvenanceBaseSnapshot(
      resolvePendingRelationCrossUserProvenance(this.store, pending),
    );
    return this.handleDecision(
      decision,
      () => ({
        target_kind: "relation",
        target_id: pendingRelId,
        action_id: actionId,
        base_file_sha256: "",
        base_snapshot: provenanceSnapshot,
        patch_payload: payload,
        conflict_fields: [],
      }),
      user,
    );
  }

  assertAiDiscoveryAccess(input: DiscoveryRunRequest, auth: AuthContext): void {
    const user = this.assertUser(auth);
    if (input.scope === "incremental_authorized") {
      assertIncrementalDiscoveryAccess(user, this.store.getOntology().domains);
      return;
    }
    assertSingleDocDiscoveryAccess(this.store, input, auth);
  }

  assertAiWikiDraftAccess(
    conceptId: string,
    oneTimeConsent: boolean | undefined,
    auth: AuthContext,
  ): void {
    this.assertUser(auth);
    assertWikiDraftConsentAccess(this.store, conceptId, oneTimeConsent === true, auth);
  }
}
