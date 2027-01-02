import {
  type AuthContext,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type ConceptCard,
  type ListConceptsResponse,
  type PendingConceptDetailResponse,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  assertWriteRole,
  normalizeTerm,
} from "@cheeses/shared";
import { isPendingDraftReadyToConfirm } from "../../core/command-pending.js";
import type { CommandService } from "../../core/command.js";
import { isBlacklistedRelPath, isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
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

function createEvidenceExcludedPredicate(store: ReadModelStore) {
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  return (ev: { readonly document_id: string; readonly relative_path: string }): boolean => {
    if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) return true;
    const liveDoc = store.getDocumentById(ev.document_id)?.document;
    return Boolean(
      liveDoc &&
        (liveDoc.excluded_by_blacklist || isBlacklistedRelPath(liveDoc.relative_path, ignorePaths)),
    );
  };
}

export function enrichPendingCardsReadiness(
  store: ReadModelStore,
  response: ListConceptsResponse,
  actor?: ActorFilter,
  readyL0AtLineLookup?: ReadyL0AtLineLookup,
): ListConceptsResponse {
  const isEvidenceExcluded = createEvidenceExcludedPredicate(store);
  const enrichCard = (card: ConceptCard): ConceptCard => {
    if (card.certification !== "pending" || card.ready_to_confirm === true || !card.pending_key) {
      return card;
    }
    const pending = store.getPendingConcept(card.pending_key);
    if (!pending) return card;
    const enrichedEvidence = enrichConceptEvidence(store, pending.evidence, actor);
    const draftSummary = resolveReadOnlyPendingDraftSummary({
      existingDraftSummary: pending.draft_summary,
      enrichedEvidence,
      isEvidenceExcluded,
      lookupL0: readyL0AtLineLookup
        ? (documentId, lineNo) => readyL0AtLineLookup(documentId, lineNo, actor)
        : undefined,
    });
    if (!isPendingDraftReadyToConfirm(pending, draftSummary)) {
      return card;
    }
    return { ...card, ready_to_confirm: true };
  };
  return {
    ...response,
    items: response.items.map(enrichCard),
    ...(response.groups
      ? {
          groups: response.groups.map((group) => ({
            ...group,
            items: group.items.map(enrichCard),
          })),
        }
      : {}),
  };
}

export async function batchConfirmPendingConceptsAction(
  store: ReadModelStore,
  command: CommandService,
  input: BatchPendingKeysRequest,
  auth: AuthContext,
  readyL0AtLineLookup?: ReadyL0AtLineLookup,
): Promise<BatchConfirmConceptsResponse> {
  assertWriteRole(auth);
  assertPendingKeysOwnedByActor(store, input.pending_keys, auth);
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  const isEvidenceExcluded = createEvidenceExcludedPredicate(store);
  const fallbackSummaries = new Map<string, string>();
  for (const rawKey of input.pending_keys) {
    const pending =
      store.getPendingConcept(rawKey) ?? store.getPendingConcept(normalizeTerm(rawKey));
    if (
      !pending ||
      isPendingEvidenceQuarantined(
        pending.evidence,
        ignorePaths,
        (id) => store.getDocumentById(id)?.document,
      ) ||
      (pending.draft_summary ?? "").trim().length > 0
    ) {
      continue;
    }
    const enrichedEvidence = enrichConceptEvidence(store, pending.evidence, auth);
    const draftSummary = resolveReadOnlyPendingDraftSummary({
      existingDraftSummary: pending.draft_summary,
      enrichedEvidence,
      isEvidenceExcluded,
      lookupL0: readyL0AtLineLookup
        ? (documentId, lineNo) => readyL0AtLineLookup(documentId, lineNo, auth)
        : undefined,
    });
    if (draftSummary && draftSummary.trim().length > 0) {
      fallbackSummaries.set(pending.pending_key, draftSummary.trim());
    }
  }
  return command.batchConfirmPendingConcepts(input, auth, fallbackSummaries);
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
    isEvidenceExcluded: createEvidenceExcludedPredicate(store),
    lookupL0: readyL0AtLineLookup
      ? (documentId, lineNo) => readyL0AtLineLookup(documentId, lineNo, actor)
      : undefined,
  });
  const draftKeyPoints = (pending.draft_key_points ?? [])
    .map((point) => point.trim())
    .filter(Boolean);
  const readyToConfirm = isPendingDraftReadyToConfirm(pending, draftSummary); // 单源就绪判据（含已缓存 L0）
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
