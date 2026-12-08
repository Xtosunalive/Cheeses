import type { AuthContext, DiscoveryRunRequest } from "@cheeses/shared";
import { CheesesError } from "@cheeses/shared";
import { canAccessPendingCandidate, isStewardForDomains } from "../../core/action-factory.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * TALOS 风险门共享辅助（从 talos-gate.ts 抽出保持宿主 ≤400 行，AGENTS §3；
 * 仅 governance 域内消费）。
 */

/** 解析概念对所属域并集（relation 类动作派单与审批权判定用）。 */
export function resolveConceptPairDomains(
  store: Pick<ReadModelStore, "getConceptById">,
  srcId?: string,
  tgtId?: string,
): string[] {
  const srcDomains = srcId ? (store.getConceptById(srcId)?.concept.domain_ids ?? []) : [];
  const tgtDomains = tgtId ? (store.getConceptById(tgtId)?.concept.domain_ids ?? []) : [];
  return [...new Set([...srcDomains, ...tgtDomains])];
}

/** ADR-094 候选隔离：pending 端点仅文档归属作者与 Owner 可处理，越权直返 403。 */
export function assertPendingEndpointAccessible(
  user: Extract<AuthContext, { kind: "user" }>,
  store: Pick<ReadModelStore, "getPendingConcept">,
  refKind: "concept" | "pending",
  refId: string,
): void {
  if (refKind !== "pending") return;
  const pendingConcept = store.getPendingConcept(refId);
  if (pendingConcept && !canAccessPendingCandidate(user, pendingConcept.owner_user_id)) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "仅文档归属作者或系统所有者可处理该待确认候选关系。",
    );
  }
}

/** 全库增量 AI 发现仅 Owner / 任意域 Steward 触发（契约 07 §4.3 AI 行）。 */
export function assertIncrementalDiscoveryAccess(
  user: Extract<AuthContext, { kind: "user" }>,
  domains: ReadonlyArray<{ readonly steward_user_ids?: readonly string[] }>,
): void {
  const isStewardAnywhere =
    user.steward_domain_ids.length > 0 ||
    domains.some((d) => (d.steward_user_ids ?? []).includes(user.user_id));
  if (user.system_role !== "owner" && !isStewardAnywhere) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "全库增量 AI 发现仅限系统所有者或知识域维护者执行。",
    );
  }
}

/** 单篇 AI 发现与范围外单次确认的作者/域隔离（ADR-094 / 契约 07 §4.3）。 */
export function assertSingleDocDiscoveryAccess(
  store: ReadModelStore,
  input: DiscoveryRunRequest,
  auth: AuthContext,
): void {
  const user = assertTaloUser(auth);
  if (input.scope !== "document" || !input.document_id) return;
  const doc = store.getDocumentById(input.document_id);
  if (!doc) return;
  const domains = store.getOntology().domains;
  if (!canAccessPendingCandidate(user, doc.document.author_user_id)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "无权对他人私有文档触发 AI 发现。");
  }
  if (input.one_time_consent !== true) return;
  const isDocAuthor = doc.document.author_user_id === user.user_id;
  const isDomainSteward = isStewardForDomains(user, doc.resolved_domain_ids ?? [], domains);
  if (user.system_role !== "owner" && !isDocAuthor && !isDomainSteward) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "范围外单次确认仅限系统所有者、所属域维护者或文档作者本人执行。",
    );
  }
}

/** Wiki 起草范围外单次确认：仅 Owner / 所属域 Steward / 概念创建者 / 证据文档作者。 */
export function assertWikiDraftConsentAccess(
  store: ReadModelStore,
  conceptId: string,
  oneTimeConsent: boolean,
  auth: AuthContext,
): void {
  const user = assertTaloUser(auth);
  if (!oneTimeConsent) return;
  const concept = store.getConceptById(conceptId)?.concept;
  if (!concept) return;
  const domains = store.getOntology().domains;
  const isSteward = isStewardForDomains(user, concept.domain_ids, domains);
  const isCreator = concept.created_by_user_id === user.user_id;
  const isEvidenceAuthor = concept.evidence.some(
    (ev) => store.getDocumentById(ev.document_id)?.document.author_user_id === user.user_id,
  );
  if (user.system_role !== "owner" && !isSteward && !isCreator && !isEvidenceAuthor) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "范围外单次确认仅限系统所有者、所属域维护者或相关文档作者执行。",
    );
  }
}

function assertTaloUser(auth: AuthContext): Extract<AuthContext, { kind: "user" }> {
  if (auth.kind === "anonymous") {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }
  if (auth.kind !== "user") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份没有执行该写操作的权限。");
  }
  return auth;
}
