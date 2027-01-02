import { apiClient } from "@/lib/api-client";
import { getLibraryGeneration } from "@/lib/api-client-core";
import { queryKeys } from "@/lib/query-keys";
import {
  extractStartLineFromLocator,
  truncateSummaryText,
  useOnDemandSummaryAtLine,
} from "@/lib/use-summary-at-line";
import { type PendingConceptDetailResponse, extractFirstSentenceFallback } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type PropertyRow, validateAndBuildConceptInput } from "./ConceptFormFields";
import { useConceptTypesQuery } from "./ConceptTypeField";
import { evidenceKey } from "./evidence-line";
import {
  buildPrefilledProperties,
  buildSelectedEvidence,
  usePendingConfirmMutations,
} from "./pending-confirm-helpers";

export interface UsePendingConceptConfirmFormOptions {
  pendingKey: string;
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onTitleResolved?: (title: string) => void;
}

function usePendingDraftHydration(params: {
  activeSessionKey: string;
  detail: PendingConceptDetailResponse | undefined;
  matchesPendingKey: boolean;
  canOfferRegen: boolean;
  applyExternalPrefill: (raw?: string | null) => boolean;
  setCanRegenerate: (next: boolean) => void;
  setName: (next: string) => void;
  setConceptType: (next: string | undefined) => void;
  setKeyPoints: (next: string[]) => void;
  setAliases: (next: string[]) => void;
  setTags: (next: string[]) => void;
  setPropertyRows: (next: PropertyRow[]) => void;
  setRemovedEvidenceKeys: (next: string[]) => void;
  setDomainIds: (next: string[]) => void;
  setErrorMsg: (next: string | null) => void;
  onTitleResolved?: (title: string) => void;
}) {
  const {
    activeSessionKey,
    detail,
    matchesPendingKey,
    canOfferRegen,
    applyExternalPrefill,
    setCanRegenerate,
    setName,
    setConceptType,
    setKeyPoints,
    setAliases,
    setTags,
    setPropertyRows,
    setRemovedEvidenceKeys,
    setDomainIds,
    setErrorMsg,
    onTitleResolved,
  } = params;
  const hydratedSessionRef = useRef<string | null>(null);

  // 切待确认概念或切库时立即重置表单与脏状态，避免旧概念草稿串态
  useEffect(() => {
    void activeSessionKey;
    hydratedSessionRef.current = null;
    setName("");
    setConceptType(undefined);
    setKeyPoints([""]);
    setAliases([]);
    setTags([]);
    setPropertyRows([]);
    setRemovedEvidenceKeys([]);
    setDomainIds([]);
    setErrorMsg(null);
  }, [
    activeSessionKey,
    setAliases,
    setConceptType,
    setDomainIds,
    setErrorMsg,
    setKeyPoints,
    setName,
    setPropertyRows,
    setRemovedEvidenceKeys,
    setTags,
  ]);

  useEffect(() => {
    if (!detail || !matchesPendingKey) return;
    const prefillSummary = truncateSummaryText(detail.draft_summary);

    if (hydratedSessionRef.current !== activeSessionKey) {
      hydratedSessionRef.current = activeSessionKey;
      setName(detail.name);
      setConceptType(undefined);
      setDomainIds(detail.suggested_domain_ids ?? []);
      if (prefillSummary) {
        applyExternalPrefill(prefillSummary);
        if (canOfferRegen) setCanRegenerate(true);
      }
      const prefilledPoints = (detail.draft_key_points ?? [])
        .map((point) => point.trim())
        .filter(Boolean);
      setKeyPoints(prefilledPoints.length > 0 ? prefilledPoints : [""]);
      setAliases(detail.suggested_aliases ?? []);
      setTags([]);
      setPropertyRows(buildPrefilledProperties(detail.draft_properties));
      setRemovedEvidenceKeys([]);
      setErrorMsg(null);
      onTitleResolved?.(detail.name);
      return;
    }

    // refetch 场景：仅当用户尚未修改且当前简介仍为空时才补填到达的 L0 简介，绝不覆盖用户草稿
    if (prefillSummary) {
      const applied = applyExternalPrefill(prefillSummary);
      if (applied && canOfferRegen) setCanRegenerate(true);
    }
  }, [
    detail,
    matchesPendingKey,
    activeSessionKey,
    canOfferRegen,
    applyExternalPrefill,
    setCanRegenerate,
    setName,
    setConceptType,
    setDomainIds,
    setKeyPoints,
    setAliases,
    setTags,
    setPropertyRows,
    setRemovedEvidenceKeys,
    setErrorMsg,
    onTitleResolved,
  ]);
}

/**
 * 待确认概念确认表单状态与按需 L0 预填逻辑（v3.10 W3）：
 * - `draft_summary` 已有内容时立即填入并允许点击重新生成（`force: true`）；
 * - `draft_summary` 为空且首条可见出处可解析 `(document_id, lineNo)` 时自动静默发起 1 次按需生成（`force: false`）；
 * - 用户手改、切待确认概念或切库时防串态且绝不覆盖用户草稿；提交失败（`onError`）绝不清空草稿。
 */
export function usePendingConceptConfirmForm({
  pendingKey,
  onConfirmed,
  onRejected,
  onTitleResolved,
}: UsePendingConceptConfirmFormOptions) {
  const libraryGeneration = getLibraryGeneration();
  const activeSessionKey = `${libraryGeneration}:${pendingKey}`;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { confirmMutation, rejectMutation, isSettled } = usePendingConfirmMutations(
    activeSessionKey,
    pendingKey,
    onConfirmed,
    onRejected,
    setErrorMsg,
  );

  const detailQuery = useQuery({
    queryKey: queryKeys.pendingConceptDetail(pendingKey),
    queryFn: () => apiClient.getPendingConceptDetail(pendingKey),
    enabled: !isSettled,
  });

  const [name, setName] = useState("");
  const [conceptType, setConceptType] = useState<string | undefined>(undefined);
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [removedEvidenceKeys, setRemovedEvidenceKeys] = useState<string[]>([]);
  // v2.0（ADR-095 ④）：所属知识域预填读侧推导的建议域；清空则确认时落默认域
  const [domainIds, setDomainIds] = useState<string[]>([]);

  const conceptTypesQuery = useConceptTypesQuery();
  const conceptTypes = conceptTypesQuery.data?.items ?? [];
  const suggestedPropertyKeys =
    conceptTypes.find((item) => item.key === conceptType)?.suggested_property_keys ?? [];

  const removedSet = useMemo(() => new Set(removedEvidenceKeys), [removedEvidenceKeys]);
  const visibleEvidence = useMemo(() => {
    const evidence = detailQuery.data?.evidence ?? [];
    return removedSet.size > 0
      ? evidence.filter((ev) => !removedSet.has(evidenceKey(ev)))
      : evidence;
  }, [detailQuery.data?.evidence, removedSet]);

  const firstVisibleEvidence = visibleEvidence[0];
  const evidenceDocId = firstVisibleEvidence?.document_id ?? "";
  const evidenceLine = extractStartLineFromLocator(undefined, firstVisibleEvidence?.locator);

  const detail = detailQuery.data;
  const matchesPendingKey = Boolean(
    detail && (!detail.pending_key || detail.pending_key === pendingKey),
  );
  const trimmedDraftSummary = truncateSummaryText(detail?.draft_summary);
  const hasDraftSummary = Boolean(trimmedDraftSummary);
  const firstFallbackSummary = firstVisibleEvidence?.excerpt
    ? extractFirstSentenceFallback(firstVisibleEvidence.excerpt)
    : "";
  const isFirstSentenceFallback = Boolean(
    hasDraftSummary && firstFallbackSummary && trimmedDraftSummary === firstFallbackSummary,
  );

  const summaryState = useOnDemandSummaryAtLine({
    sessionKey: activeSessionKey,
    documentId: evidenceDocId,
    lineNo: evidenceLine,
    autoTrigger: Boolean(
      matchesPendingKey &&
        !isSettled &&
        (!hasDraftSummary || isFirstSentenceFallback) &&
        evidenceDocId &&
        evidenceLine !== null,
    ),
    allowAutoReplacePrefill: isFirstSentenceFallback,
  });

  usePendingDraftHydration({
    activeSessionKey,
    detail,
    matchesPendingKey,
    canOfferRegen: Boolean(!isFirstSentenceFallback && evidenceDocId && evidenceLine !== null),
    applyExternalPrefill: summaryState.applyExternalPrefill,
    setCanRegenerate: summaryState.setCanRegenerate,
    setName,
    setConceptType,
    setKeyPoints,
    setAliases,
    setTags,
    setPropertyRows,
    setRemovedEvidenceKeys,
    setDomainIds,
    setErrorMsg,
    onTitleResolved,
  });

  const handleConfirm = useCallback(() => {
    const validated = validateAndBuildConceptInput({
      name,
      type: conceptType,
      summary: summaryState.summary,
      keyPoints,
      aliases,
      tags,
      propertyRows,
    });
    if (!validated.ok) {
      setErrorMsg(validated.error);
      return;
    }
    setErrorMsg(null);
    const selectedEvidence = detailQuery.data
      ? buildSelectedEvidence(detailQuery.data.evidence, removedEvidenceKeys)
      : undefined;
    confirmMutation.mutate({
      pending_key: pendingKey,
      ...validated.data,
      ...(selectedEvidence ? { evidence: selectedEvidence } : {}),
      ...(domainIds.length > 0 ? { domain_ids: domainIds } : {}),
    });
  }, [
    name,
    conceptType,
    summaryState.summary,
    keyPoints,
    aliases,
    tags,
    propertyRows,
    removedEvidenceKeys,
    detailQuery.data,
    confirmMutation,
    pendingKey,
    domainIds,
  ]);

  const handleReject = useCallback(() => {
    setErrorMsg(null);
    rejectMutation.mutate({ pending_key: pendingKey });
  }, [rejectMutation, pendingKey]);

  const canRegenerateSummary =
    summaryState.canRegenerate && Boolean(evidenceDocId && evidenceLine !== null);

  return {
    detailQuery,
    name,
    setName,
    conceptType,
    setConceptType,
    summary: summaryState.summary,
    handleSummaryChange: summaryState.handleSummaryChange,
    summaryGenerating: summaryState.isGenerating,
    canRegenerateSummary,
    handleRegenerateSummary: summaryState.handleRegenerate,
    keyPoints,
    setKeyPoints,
    aliases,
    setAliases,
    tags,
    setTags,
    propertyRows,
    setPropertyRows,
    removedEvidenceKeys,
    setRemovedEvidenceKeys,
    removedSet,
    visibleEvidence,
    domainIds,
    setDomainIds,
    errorMsg,
    conceptTypes,
    suggestedPropertyKeys,
    confirmMutation,
    rejectMutation,
    handleConfirm,
    handleReject,
  };
}
