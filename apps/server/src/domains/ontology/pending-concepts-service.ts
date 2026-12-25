import {
  type AuthContext,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type PendingConceptDetailResponse,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  assertWriteRole,
} from "@cheeses/shared";
import { isPendingDraftReadyToConfirm } from "../../core/command-pending.js";
import type { CommandService } from "../../core/command.js";
import { isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { resolveSuggestedDomainIds } from "../../core/pending-domain-suggestion.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { createVisibleDocShortNamePredicate } from "../../core/visible-doc-link-filter.js";
import { enrichConceptEvidence, groupEvidenceByDocument } from "./evidence-enrichment.js";
import { resolveReadOnlyPendingDraftSummary } from "./pending-l0-prefill-pure.js";

/**
 * v3.9 W3（ADR-129 / AC-R2-13）：按 `(documentId, lineNo)` 只读查询原段已就绪 L0 摘要的函数端口。
 * 由 `boot/library-runtime.ts` 注入 `SummaryProjectionService` 实现，保持 `ontology` 不依赖
 * `summary`（守 Rule 5c 无环），零额外调模、零落盘。
 */
export type ReadyL0AtLineLookup = (
  documentId: string,
  lineNo: number,
  actor?: ActorFilter,
) => string | null;

function assertPendingKeysOwnedByActor(
  store: ReadModelStore,
  pendingKeys: readonly string[],
  auth: AuthContext,
): void {
  for (const key of pendingKeys) {
    const pending = store.getPendingConcept(key);
    if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权操作他人私有文档衍生的待确认候选。");
    }
  }
}

export async function stashPendingConceptAction(
  store: ReadModelStore,
  command: CommandService,
  input: StashPendingConceptRequest,
  auth: AuthContext,
): Promise<StashPendingConceptResponse> {
  assertWriteRole(auth);
  const doc = store.getDocumentById(input.evidence.document_id);
  if (doc && !canActorSeeAuthor(auth, doc.document.author_user_id)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "无权在他人的原始文档上创建待确认候选。");
  }
  return command.stashPendingConcept(input, auth);
}

export async function batchConfirmPendingConceptsAction(
  store: ReadModelStore,
  command: CommandService,
  input: BatchPendingKeysRequest,
  auth: AuthContext,
): Promise<BatchConfirmConceptsResponse> {
  assertWriteRole(auth);
  assertPendingKeysOwnedByActor(store, input.pending_keys, auth);
  return command.batchConfirmPendingConcepts(input, auth);
}

export async function batchRejectPendingConceptsAction(
  store: ReadModelStore,
  command: CommandService,
  input: BatchPendingKeysRequest,
  auth: AuthContext,
): Promise<BatchRejectConceptsResponse> {
  assertWriteRole(auth);
  assertPendingKeysOwnedByActor(store, input.pending_keys, auth);
  return command.batchRejectPendingConcepts(input, auth);
}

export function getPendingConceptDetailAction(
  store: ReadModelStore,
  resolvedPendingKey: string,
  actor?: ActorFilter,
  readyL0AtLineLookup?: ReadyL0AtLineLookup,
): PendingConceptDetailResponse {
  const pending = store.getPendingConcept(resolvedPendingKey);
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  const isVisibleDoc = createVisibleDocShortNamePredicate(store.documentsById, ignorePaths, actor);
  if (
    !pending ||
    !canActorSeeAuthor(actor, pending.owner_user_id) ||
    ((pending.origin ?? "wikilink") === "wikilink" && isVisibleDoc(pending.name)) ||
    isPendingEvidenceQuarantined(
      pending.evidence,
      ignorePaths,
      (id) => store.getDocumentById(id)?.document,
    )
  ) {
    throw new CheesesError(404, "NOT_FOUND", "未找到待确认概念候选，请刷新后重试。");
  }

  const enrichedEvidence = enrichConceptEvidence(store, pending.evidence, actor);
  const piiTagged = pending.evidence.some(
    (ev) => store.getDocumentById(ev.document_id)?.pii_tagged === true,
  );
  const draftSummary = resolveReadOnlyPendingDraftSummary({
    existingDraftSummary: pending.draft_summary,
    enrichedEvidence,
    lookupL0: readyL0AtLineLookup
      ? (documentId, lineNo) => readyL0AtLineLookup(documentId, lineNo, actor)
      : undefined,
  });
  const draftKeyPoints = (pending.draft_key_points ?? [])
    .map((point) => point.trim())
    .filter(Boolean);
  const readyToConfirm = isPendingDraftReadyToConfirm(pending); // 单源就绪判据（ADR-096）
  return {
    pending_key: pending.pending_key,
    name: pending.name,
    certification: "pending",
    evidence: enrichedEvidence,
    evidence_by_document: groupEvidenceByDocument(enrichedEvidence),
    ...(piiTagged ? { pii_tagged: true } : {}),
    ...(draftSummary !== undefined && draftSummary.trim().length > 0
      ? { draft_summary: draftSummary }
      : {}),
    ...(draftKeyPoints.length > 0 ? { draft_key_points: draftKeyPoints } : {}),
    ...(Object.keys(pending.draft_properties ?? {}).length > 0
      ? { draft_properties: pending.draft_properties ?? {} }
      : {}),
    ...((pending.origin === "llm_discovery" || pending.origin === "wikilink") &&
    pending.draft_aliases &&
    pending.draft_aliases.length > 0
      ? { suggested_aliases: pending.draft_aliases }
      : {}),
    ready_to_confirm: readyToConfirm,
    suggested_domain_ids: resolveSuggestedDomainIds(store, pending.evidence, actor),
    owner_user_id: pending.owner_user_id ?? null,
  };
}
