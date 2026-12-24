import {
  type AuthContext,
  CheesesError,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type ProposalQueuedResponse,
  type UpdateConceptRequest,
} from "@cheeses/shared";
import {
  type RiskDecision,
  canDirectExecuteConceptWrite,
  classifyConceptUpdateRisk,
  evaluateRiskAction,
} from "../../core/action-factory.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  validateConceptCreateInput,
  validateConceptUpdateInput,
} from "../../core/validator-concept-inputs.js";
import type { ChangeProposalService } from "./change-proposal-service.js";
import { resolveConceptPairDomains } from "./talos-helpers.js";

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
}
