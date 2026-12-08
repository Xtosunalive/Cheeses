import crypto from "node:crypto";
import type {
  AuthContext,
  ChangeProposal,
  ClusterAcceptRequest,
  Concept,
  ConceptWriteResponse,
  CreateConceptRequest,
  CreateRelationRequest,
  PendingRelationConfirmRequest,
  ProposalTargetKind,
  UpdateConceptRequest,
  WikiApplyRequest,
} from "@cheeses/shared";
import { CheesesError, getActorRole, getActorUserId, normalizeTerm } from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

function uniqueStrings(items: readonly string[]): string[] {
  return [...new Set(items.filter((x) => typeof x === "string" && x.length > 0))];
}

function stringArrayFromRecord(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === "string") : [];
}

/**
 * 治理域统一用户身份守卫（从 ChangeProposalService 抽出共享，M18 跨作者路由复用）：
 * 匿名 401；非登录成员身份（系统/AI 消费端）一律 403。
 */
export function assertGovernanceUserAuth(
  auth: AuthContext,
): Extract<AuthContext, { kind: "user" }> {
  if (auth.kind === "anonymous") {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }
  if (auth.kind !== "user") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份无权操作变更申请。");
  }
  return auth;
}

/**
 * 解析提案目标所属的全部知识域 ID（用于多域 Steward 派单与审批权判定）。
 */
export function resolveTargetDomainIds(
  store: ReadModelStore,
  targetKind: ProposalTargetKind,
  targetId: string,
  patchPayload: Record<string, unknown>,
  baseSnapshot: Record<string, unknown>,
): string[] {
  if (targetKind === "concept") {
    const existing = store.getConceptById(targetId)?.concept;
    if (existing) {
      return uniqueStrings([
        ...existing.domain_ids,
        ...stringArrayFromRecord(patchPayload, "domain_ids"),
      ]);
    }
    const fromPatch = stringArrayFromRecord(patchPayload, "domain_ids");
    if (fromPatch.length > 0) return uniqueStrings(fromPatch);
    return uniqueStrings(stringArrayFromRecord(baseSnapshot, "domain_ids"));
  }

  if (targetKind === "relation") {
    const existingRel = store.getRelationById(targetId);
    const pendingRel = store.getPendingRelation(targetId);
    const sourceId =
      existingRel?.source_id ??
      (pendingRel?.source_ref_kind === "concept" ? pendingRel.source_ref : undefined) ??
      (typeof patchPayload.source_id === "string" ? patchPayload.source_id : undefined);
    const targetConceptId =
      existingRel?.target_id ??
      (pendingRel?.target_ref_kind === "concept" ? pendingRel.target_ref : undefined) ??
      (typeof patchPayload.target_id === "string" ? patchPayload.target_id : undefined);
    const srcDomains = sourceId ? (store.getConceptById(sourceId)?.concept.domain_ids ?? []) : [];
    const tgtDomains = targetConceptId
      ? (store.getConceptById(targetConceptId)?.concept.domain_ids ?? [])
      : [];
    return uniqueStrings([...srcDomains, ...tgtDomains]);
  }

  // cluster
  const targetConceptId =
    typeof patchPayload.target_concept_id === "string" ? patchPayload.target_concept_id : undefined;
  if (targetConceptId) {
    const target = store.getConceptById(targetConceptId)?.concept;
    if (target) return uniqueStrings(target.domain_ids);
  }
  // M18（R18）：归并提案派单域 = attach_certified 目标概念域 ∪ 候选证据文档 resolved_domain_ids 并集。
  const cluster = store.listSynonymClusters().find((entry) => entry.cluster_id === targetId);
  if (cluster) {
    const domainIds = new Set<string>();
    if (cluster.target_mode === "attach_certified") {
      for (const id of store.getConceptById(cluster.primary_key)?.concept.domain_ids ?? []) {
        domainIds.add(id);
      }
    }
    for (const key of [cluster.primary_key, ...cluster.member_pending_keys]) {
      const pending = store.getPendingConcept(key);
      if (!pending) continue;
      for (const ev of pending.evidence) {
        for (const id of store.getDocumentById(ev.document_id)?.resolved_domain_ids ?? []) {
          domainIds.add(id);
        }
      }
    }
    if (domainIds.size > 0) {
      return uniqueStrings([...domainIds]);
    }
  }
  return uniqueStrings(stringArrayFromRecord(patchPayload, "domain_ids"));
}

const PROPOSAL_ACTION_LABELS: Record<string, string> = {
  "concept.create": "新建概念",
  "concept.update": "更新概念内容",
  "concept.update_l3": "修改概念正式定义",
  "concept.wiki_apply": "应用百科草稿",
  "cluster.accept": "跨作者同义归并",
  "relation.create": "建立概念关系",
  "relation.delete": "移除概念关系",
  "relation.confirm_pending": "确认候选关系",
  "relation.reject_pending": "驳回候选关系",
};

export function markProposalSupersededTx(
  collab: CollabSqliteEngine,
  auditChain: AuditChainManager,
  auth: AuthContext,
  proposal: ChangeProposal,
  reason: string,
  updateStatus: (
    collab: CollabSqliteEngine,
    input: {
      readonly proposalId: string;
      readonly status: "superseded";
      readonly reviewerUserId?: string | null;
      readonly reviewComment?: string;
      readonly resolvedAt?: string | null;
    },
  ) => ChangeProposal | null,
): void {
  commitGovernanceTx(collab, auditChain, {
    auth,
    actionId: "governance.proposal_approve",
    riskTier: "L3",
    proposalId: proposal.proposal_id,
    outcome: "superseded",
    detailSummary: `变更申请基线过期自动标为已过期：${proposal.proposal_id}`,
    activity: {
      targetKind: proposal.target_kind,
      targetId: proposal.target_id,
      eventType: "proposal.superseded",
      summary: "基线变更冲突，变更申请自动标记为已过期",
      payload: { proposal_id: proposal.proposal_id, reason },
    },
    beforeCommit: (now) => {
      updateStatus(collab, {
        proposalId: proposal.proposal_id,
        status: "superseded",
        reviewerUserId: getActorUserId(auth),
        reviewComment: reason,
        resolvedAt: now,
      });
    },
  });
}

export function formatProposalActionLabel(actionId: string): string {
  return PROPOSAL_ACTION_LABELS[actionId] ?? "变更申请";
}

function buildUpdateConceptPayload(
  proposal: ChangeProposal,
  current: Concept,
  currentFileSha256: string,
): UpdateConceptRequest {
  const patch = proposal.patch_payload;
  const base = proposal.base_snapshot;
  const str = (key: string, fallback: string): string =>
    typeof patch[key] === "string"
      ? patch[key]
      : typeof base[key] === "string"
        ? base[key]
        : fallback;
  const strArr = (key: string, fallback: readonly string[]): string[] => {
    if (Array.isArray(patch[key])) return patch[key].map(String);
    if (Array.isArray(base[key])) return base[key].map(String);
    return [...fallback];
  };

  return {
    name: str("name", current.name),
    summary: str("summary", current.summary),
    key_points: strArr("key_points", current.key_points),
    aliases: strArr("aliases", current.aliases),
    tags: strArr("tags", current.tags),
    domain_ids: strArr("domain_ids", current.domain_ids),
    properties:
      typeof patch.properties === "object" &&
      patch.properties !== null &&
      !Array.isArray(patch.properties)
        ? (patch.properties as UpdateConceptRequest["properties"])
        : current.properties,
    ...(patch.append_evidence
      ? { append_evidence: patch.append_evidence as UpdateConceptRequest["append_evidence"] }
      : {}),
    ...(Array.isArray(patch.remove_evidence)
      ? { remove_evidence: patch.remove_evidence as UpdateConceptRequest["remove_evidence"] }
      : {}),
    expected_file_sha256:
      proposal.base_file_sha256 ||
      (typeof patch.expected_file_sha256 === "string" && patch.expected_file_sha256.length > 0
        ? patch.expected_file_sha256
        : currentFileSha256),
  };
}

export interface ExecutedProposalOutcome {
  readonly writeResponse?: ConceptWriteResponse;
  readonly mergedFromStaleBase: boolean;
}

export async function executeApprovedProposal(
  store: ReadModelStore,
  command: CommandService,
  proposal: ChangeProposal,
  auth: AuthContext,
): Promise<ExecutedProposalOutcome> {
  const payload = proposal.patch_payload;

  if (proposal.action_id === "concept.create") {
    const createPayload = payload as unknown as CreateConceptRequest;
    if (!createPayload.allow_duplicate_name) {
      const targetNorm = normalizeTerm(createPayload.name);
      for (const rec of store.conceptsById.values()) {
        if (
          rec.concept.certification === "certified" &&
          rec.concept.lifecycle === "active" &&
          normalizeTerm(rec.concept.name) === targetNorm
        ) {
          throw new CheesesError(
            409,
            "CONFLICT_DISK_MODIFIED",
            `已存在同名概念「${rec.concept.name}」，请刷新后确认是否仍需新建。`,
          );
        }
      }
    }
    const writeResponse = await command.createConcept(createPayload, auth);
    return { writeResponse, mergedFromStaleBase: false };
  }

  if (proposal.action_id === "concept.wiki_apply") {
    const writeResponse = await command.applyWikiDraft(
      proposal.target_id,
      payload as unknown as WikiApplyRequest,
      auth,
    );
    return { writeResponse, mergedFromStaleBase: false };
  }

  if (proposal.target_kind === "concept") {
    const runtime = store.getConceptById(proposal.target_id);
    if (!runtime) {
      throw new CheesesError(409, "PROPOSAL_SUPERSEDED", "目标概念已不存在，申请已过期。");
    }
    const mergedFromStaleBase =
      proposal.base_file_sha256.length > 0 && proposal.base_file_sha256 !== runtime.file_sha256;
    const updateReq = buildUpdateConceptPayload(proposal, runtime.concept, runtime.file_sha256);
    const writeResponse = await command.updateConcept(proposal.target_id, updateReq, auth);
    return { writeResponse, mergedFromStaleBase };
  }

  if (proposal.action_id === "cluster.accept") {
    const res = await command.acceptCluster(
      proposal.target_id,
      payload as unknown as ClusterAcceptRequest,
      auth,
    );
    return {
      writeResponse:
        res.concept && res.file_sha256 && res.ontology_version
          ? {
              concept: res.concept,
              file_sha256: res.file_sha256,
              ontology_version: res.ontology_version,
            }
          : undefined,
      mergedFromStaleBase: false,
    };
  }

  if (proposal.action_id === "relation.create") {
    await command.createRelation(payload as unknown as CreateRelationRequest, auth);
    return { mergedFromStaleBase: false };
  }

  if (proposal.action_id === "relation.delete") {
    await command.deleteRelation(proposal.target_id, auth);
    return { mergedFromStaleBase: false };
  }

  if (proposal.action_id === "relation.confirm_pending") {
    await command.confirmPendingRelation(
      proposal.target_id,
      payload as unknown as PendingRelationConfirmRequest,
      auth,
    );
    return { mergedFromStaleBase: false };
  }

  if (proposal.action_id === "relation.reject_pending") {
    await command.rejectPendingRelation(proposal.target_id, auth);
    return { mergedFromStaleBase: false };
  }

  throw new CheesesError(422, "VALIDATION_ERROR", `不支持的申请动作类型：${proposal.action_id}`);
}

export function commitGovernanceTx(
  collab: CollabSqliteEngine,
  auditChain: AuditChainManager,
  params: {
    readonly auth: AuthContext;
    readonly actionId: string;
    readonly riskTier: "L1" | "L2" | "L3";
    readonly proposalId: string;
    readonly outcome: string;
    readonly detailSummary: string;
    readonly activity: {
      readonly targetKind: string;
      readonly targetId: string;
      readonly eventType: string;
      readonly summary: string;
      readonly payload?: Record<string, unknown>;
    };
    readonly extraActivity?: {
      readonly targetKind: string;
      readonly targetId: string;
      readonly eventType: string;
      readonly summary: string;
      readonly payload?: Record<string, unknown>;
    };
    readonly beforeCommit?: (now: string) => void;
  },
): void {
  const now = new Date().toISOString();
  const actorUserId = getActorUserId(params.auth);
  const actorRole = getActorRole(params.auth);

  const tx = collab.db.transaction(() => {
    params.beforeCommit?.(now);
    collab.recordActivityEvent({
      eventId: crypto.randomUUID(),
      targetKind: params.activity.targetKind,
      targetId: params.activity.targetId,
      actorUserId,
      eventType: params.activity.eventType,
      summary: params.activity.summary,
      payloadJson: JSON.stringify(params.activity.payload ?? {}),
      createdAt: now,
    });
    if (params.extraActivity) {
      collab.recordActivityEvent({
        eventId: crypto.randomUUID(),
        targetKind: params.extraActivity.targetKind,
        targetId: params.extraActivity.targetId,
        actorUserId,
        eventType: params.extraActivity.eventType,
        summary: params.extraActivity.summary,
        payloadJson: JSON.stringify(params.extraActivity.payload ?? {}),
        createdAt: now,
      });
    }
    collab.recordSystemChangeCursor({
      family: "governance",
      entityId: params.proposalId,
      updatedAt: now,
    });
    return auditChain.appendEntryInCurrentTx({
      actorUserId,
      actorRole,
      actionId: params.actionId,
      riskTier: params.riskTier,
      targetRef: params.proposalId,
      outcome: params.outcome,
      detailSummary: params.detailSummary,
      createdAt: now,
    });
  });

  const head = tx();
  auditChain.flushExternalAnchor(head.seq, head.entryHash);
}
