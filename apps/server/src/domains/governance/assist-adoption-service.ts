import {
  type AuthContext,
  CheesesError,
  type DedupeAcceptRequest,
  type DedupeAcceptResponse,
  type DedupeBatchAcceptResponse,
  type DedupeRejectRequest,
  type DedupeRejectResponse,
  type RelationSuggestionAcceptRequest,
  type RelationSuggestionAcceptResponse,
  type RelationSuggestionRejectRequest,
  type RelationSuggestionRejectResponse,
} from "@cheeses/shared";
import { evaluateRiskAction } from "../../core/action-factory.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import {
  buildDedupeRejectionDecision,
  buildRelationSuggestionRejectionDecision,
  dedupeCandidateFingerprint,
  relationSuggestionFingerprint,
} from "../../core/normalize.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  validateDedupeBatchNotAmbiguous,
  validateRelationTypeForSuggestion,
} from "../../core/validator-relations.js";
import type { AssistService } from "../assist/index.js";
import {
  assertPendingRefAccessible,
  assertRefExists,
  buildCrossAuthorProvenance,
  recomputeCandidateFlags,
  resolvePrimaryAndSecondaryRefs,
  resolveRefInfo,
} from "./assist-adoption-helpers.js";
import type { ChangeProposalService } from "./change-proposal-service.js";
import { assertGovernanceUserAuth } from "./proposal-execution.js";
import { resolveConceptPairDomains } from "./talos-helpers.js";

/**
 * v3.0 M23 建库辅助采纳编排服务（governance → assist 单向依赖，Rule 5c；绝不绕过
 * Command 直写真身，Iron Rule 1）：
 * - 采纳：ADR-094 候选作者隔离写门 + TALOS 三态闭环（本人同域直行 / 跨人跨域转 Steward 提案 / 越权拒绝）；
 * - 忽略：`decisions.yaml` 永久驳回留痕（幂等，永不复现）；
 * - 批量采纳：先整批过 VAL-14 歧义门（零写副作用），再逐条走单条采纳管线。
 */

export class AssistAdoptionService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly assist: AssistService,
    private readonly command: CommandService,
    private readonly proposals: ChangeProposalService,
    private readonly collab: CollabSqliteEngine,
  ) {}

  /** 单条采纳去重候选：作者隔离 403 门 → TALOS 三态（直行 / 转提案 / 拒绝），歧义标志以实时扫描为准强制执行。 */
  async acceptDedupe(
    candidateInput: DedupeAcceptRequest,
    auth: AuthContext,
  ): Promise<DedupeAcceptResponse> {
    assertGovernanceUserAuth(auth);
    const left = assertRefExists(
      resolveRefInfo(this.store, candidateInput.left_ref_kind, candidateInput.left_ref_id),
    );
    const right = assertRefExists(
      resolveRefInfo(this.store, candidateInput.right_ref_kind, candidateInput.right_ref_id),
    );
    // ADR-094 写前作者隔离：他人私有 pending 端点严禁非本人/非 Owner 触碰（先于任何写，零副作用）。
    assertPendingRefAccessible(auth, left);
    assertPendingRefAccessible(auth, right);
    const fingerprint =
      candidateInput.fingerprint ??
      dedupeCandidateFingerprint(
        { ref_kind: left.ref_kind, ref_id: left.ref_id },
        { ref_kind: right.ref_kind, ref_id: right.ref_id },
      );
    const { primary } = resolvePrimaryAndSecondaryRefs(candidateInput, left, right);
    // 歧义标志以实时扫描为准；候选不在扫描集（如刚落盘的实体）时按库体现值重算并同样强制。
    const live = this.assist
      .scanDedupe({}, auth)
      .items.find((item) => item.fingerprint === fingerprint);
    const flags = live
      ? {
          reasons: live.ambiguity_reasons,
          crossAuthor: live.cross_author,
          crossDomain: live.cross_domain,
        }
      : recomputeCandidateFlags(left, right);

    // isSelfOwned：主端归属 = 操作者本人或 Owner（对齐 gateClusterAccept 先例，防任意登录用户直写他人同作者实体）。
    const isSelfOwned =
      auth.kind === "user" &&
      (auth.system_role === "owner" || primary.owner_user_id === auth.user_id);
    const decision = evaluateRiskAction({
      auth,
      actionId: "assist.dedupe_accept",
      targetDomainIds: [...primary.domain_ids],
      domains: this.store.getOntology().domains,
      isSelfOwned,
      isCrossAuthor: flags.crossAuthor,
      isCrossDomain: flags.crossDomain,
    });

    if (decision.decision === "allow") {
      const result = await this.command.acceptDedupeMerge(candidateInput, auth);
      return {
        queued: false,
        fingerprint,
        applied_action: result.applied_action,
        ...(result.primary_concept ? { primary_concept: result.primary_concept } : {}),
        ...(result.primary_pending
          ? { primary_pending: result.primary_pending as DedupeAcceptResponse["primary_pending"] }
          : {}),
        ...(result.file_sha256 ? { file_sha256: result.file_sha256 } : {}),
        ...(result.ontology_version ? { ontology_version: result.ontology_version } : {}),
      };
    }
    if (decision.decision === "create_proposal") {
      const provenance = flags.crossAuthor
        ? buildCrossAuthorProvenance(this.collab, [left.owner_user_id, right.owner_user_id])
        : {};
      // 跨人时带出处标注；空对象时 createProposal 自动回填主概念运行态基线快照。
      const proposal = this.proposals.createProposal(
        {
          target_kind: "concept",
          target_id: primary.ref_id,
          action_id: "assist.dedupe_accept",
          base_file_sha256: "",
          base_snapshot: provenance,
          patch_payload: candidateInput as unknown as Record<string, unknown>,
          conflict_fields: [],
        },
        auth,
      );
      return { queued: true, fingerprint, proposal };
    }
    throw new CheesesError(decision.status, decision.code, decision.message);
  }

  /**
   * 批量采纳：先一次扫描整批过 VAL-14 歧义门（零写副作用，任一歧义项整批 422），
   * 再逐条走单条采纳管线；中途硬错误即中止并在错误信息中如实报告已落盘 / 已转提案数。
   */
  async batchAcceptDedupe(
    items: readonly DedupeAcceptRequest[],
    auth: AuthContext,
  ): Promise<DedupeBatchAcceptResponse> {
    assertGovernanceUserAuth(auth);
    const liveItems = this.assist.scanDedupe({}, auth).items;
    const liveByFingerprint = new Map(liveItems.map((item) => [item.fingerprint, item]));
    const precheck = items.map((item) => {
      const left = resolveRefInfo(this.store, item.left_ref_kind, item.left_ref_id);
      const right = resolveRefInfo(this.store, item.right_ref_kind, item.right_ref_id);
      // ADR-094 整批写前作者隔离：任一项涉及他人私有 pending 在任何写之前整批 403 拦截。
      assertPendingRefAccessible(auth, left);
      assertPendingRefAccessible(auth, right);
      const fingerprint =
        item.fingerprint ??
        dedupeCandidateFingerprint(
          { ref_kind: item.left_ref_kind, ref_id: item.left_ref_id },
          { ref_kind: item.right_ref_kind, ref_id: item.right_ref_id },
        );
      const live = liveByFingerprint.get(fingerprint);
      if (live) {
        return {
          fingerprint,
          ambiguous: live.ambiguous,
          ambiguity_reasons: live.ambiguity_reasons,
        };
      }
      const flags = left && right ? recomputeCandidateFlags(left, right) : { reasons: [] };
      return { fingerprint, ambiguous: flags.reasons.length > 0, ambiguity_reasons: flags.reasons };
    });
    validateDedupeBatchNotAmbiguous(precheck);

    const results: DedupeAcceptResponse[] = [];
    let appliedCount = 0;
    let queuedCount = 0;
    for (const item of items) {
      try {
        const result = await this.acceptDedupe(item, auth);
        results.push(result);
        if (result.queued) queuedCount += 1;
        else appliedCount += 1;
      } catch (error) {
        if (error instanceof CheesesError) {
          throw new CheesesError(
            error.status,
            error.code,
            `批量采纳在第 ${results.length + 1} 项中止：${error.message}（已落盘 ${appliedCount} 项、转提案 ${queuedCount} 项）`,
            {
              details: [
                {
                  field: "items",
                  message: `已完成 ${results.length} 项，失败项序号 ${results.length + 1}`,
                },
              ],
              remediation: "请刷新候选状态后，对剩余候选重新发起批量采纳。",
            },
          );
        }
        throw error;
      }
    }
    return { results, applied_count: appliedCount, queued_count: queuedCount };
  }

  /** 采纳建图建议落盘：VAL-15 先拦（422），再 TALOS 三态（本人同域直行 / 跨人跨域转提案）。 */
  async acceptRelationSuggestion(
    input: RelationSuggestionAcceptRequest,
    auth: AuthContext,
  ): Promise<RelationSuggestionAcceptResponse> {
    const user = assertGovernanceUserAuth(auth);
    const ontology = this.store.getOntology();
    validateRelationTypeForSuggestion(input.relation_type, ontology.relation_types);
    const source = this.store.getConceptById(input.source_id)?.concept;
    const target = this.store.getConceptById(input.target_id)?.concept;
    if (!source || !target) {
      throw new CheesesError(404, "NOT_FOUND", "建图建议的端点概念已不存在，请刷新后重试。");
    }
    const crossDomain =
      source.domain_ids.length > 0 &&
      target.domain_ids.length > 0 &&
      source.domain_ids.every((id) => !target.domain_ids.includes(id));
    const crossAuthor =
      source.created_by_user_id != null &&
      target.created_by_user_id != null &&
      source.created_by_user_id !== target.created_by_user_id;
    const isSelfOwned =
      user.system_role === "owner" ||
      source.created_by_user_id === user.user_id ||
      target.created_by_user_id === user.user_id;

    const decision = evaluateRiskAction({
      auth,
      actionId: "assist.relation_accept",
      targetDomainIds: resolveConceptPairDomains(this.store, input.source_id, input.target_id),
      domains: ontology.domains,
      isSelfOwned,
      isCrossAuthor: crossAuthor,
      isCrossDomain: crossDomain,
    });

    if (decision.decision === "allow") {
      const result = await this.command.createSuggestedRelation(input, auth);
      return {
        queued: false,
        relation: result.relation,
        ontology_version: result.ontology_version,
      };
    }
    if (decision.decision === "create_proposal") {
      const provenance = crossAuthor
        ? buildCrossAuthorProvenance(this.collab, [
            source.created_by_user_id ?? null,
            target.created_by_user_id ?? null,
          ])
        : {};
      const proposal = this.proposals.createProposal(
        {
          target_kind: "relation",
          target_id: `${input.source_id}->${input.target_id}`,
          action_id: "assist.relation_accept",
          base_file_sha256: "",
          base_snapshot: provenance,
          patch_payload: input as unknown as Record<string, unknown>,
          conflict_fields: [],
        },
        auth,
      );
      return { queued: true, proposal };
    }
    throw new CheesesError(decision.status, decision.code, decision.message);
  }

  /** 忽略去重候选：先校验 pending 归属权（403），再向 `decisions.yaml` 追加 kind=dedupe 永久驳回指纹。 */
  async rejectDedupe(input: DedupeRejectRequest, auth: AuthContext): Promise<DedupeRejectResponse> {
    assertGovernanceUserAuth(auth);
    assertPendingRefAccessible(
      auth,
      resolveRefInfo(this.store, input.left_ref_kind, input.left_ref_id),
    );
    assertPendingRefAccessible(
      auth,
      resolveRefInfo(this.store, input.right_ref_kind, input.right_ref_id),
    );
    const fingerprint =
      input.fingerprint ??
      dedupeCandidateFingerprint(
        { ref_kind: input.left_ref_kind, ref_id: input.left_ref_id },
        { ref_kind: input.right_ref_kind, ref_id: input.right_ref_id },
      );
    const entry = await this.command.recordAssistDecision(
      buildDedupeRejectionDecision(fingerprint),
      auth,
    );
    return { rejected: true, fingerprint, entry };
  }

  /** 忽略建图建议：追加 kind=relation_suggestion 永久驳回指纹（正反向均命中即不复现）。 */
  async rejectRelationSuggestion(
    input: RelationSuggestionRejectRequest,
    auth: AuthContext,
  ): Promise<RelationSuggestionRejectResponse> {
    assertGovernanceUserAuth(auth);
    const fingerprint =
      input.fingerprint ??
      relationSuggestionFingerprint(input.source_id, input.relation_type, input.target_id);
    const entry = await this.command.recordAssistDecision(
      buildRelationSuggestionRejectionDecision(
        input.source_id,
        input.relation_type,
        input.target_id,
      ),
      auth,
    );
    return { rejected: true, fingerprint, entry };
  }
}
