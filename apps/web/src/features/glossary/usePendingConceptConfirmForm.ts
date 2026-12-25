import { ApiClientError, apiClient } from "@/lib/api-client";
import { getLibraryGeneration } from "@/lib/api-client-core";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type PropertyRow, validateAndBuildConceptInput } from "./ConceptFormFields";
import { useConceptTypesQuery } from "./ConceptTypeField";
import { evidenceKey } from "./evidence-line";

export interface UsePendingConceptConfirmFormOptions {
  pendingKey: string;
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onTitleResolved?: (title: string) => void;
}

function normalizeDraftSummary(raw?: string | null): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  return Array.from(trimmed).slice(0, MAX_SUMMARY_LENGTH).join("");
}

function buildPrefilledProperties(draftProperties?: Record<string, unknown>): PropertyRow[] {
  return Object.entries(draftProperties ?? {}).map(([key, value], idx) => ({
    id: `pending-prop-${idx}-${key}`,
    key,
    value: String(value),
  }));
}

function buildSelectedEvidence(
  evidence: ReadonlyArray<{
    document_id: string;
    relative_path: string;
    content_hash: string;
    locator: string;
    excerpt: string;
  }>,
  removedKeys: readonly string[],
) {
  if (removedKeys.length === 0) return undefined;
  const removedSet = new Set(removedKeys);
  return evidence
    .filter((ev) => !removedSet.has(evidenceKey(ev)))
    .map(({ document_id, relative_path, content_hash, locator, excerpt }) => ({
      document_id,
      relative_path,
      content_hash,
      locator,
      excerpt,
    }));
}

function usePendingConfirmMutations(
  activeSessionKey: string,
  pendingKey: string,
  onConfirmed: (conceptId: string) => void,
  onRejected: () => void,
  setErrorMsg: (msg: string | null) => void,
) {
  const queryClient = useQueryClient();
  const [isSettled, setIsSettled] = useState(false);
  const settledRef = useRef(false);

  useEffect(() => {
    void activeSessionKey;
    settledRef.current = false;
    setIsSettled(false);
    return () => {
      // 仅在组件卸载（0 个活跃 observer）后清理已办结候选的缓存，避免卸载前 removeQueries 触发重拉 404
      if (settledRef.current) {
        queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(pendingKey) });
      }
    };
  }, [activeSessionKey, pendingKey, queryClient]);

  const finishAndInvalidate = async (afterCancel: () => void) => {
    settledRef.current = true;
    setIsSettled(true);
    const selfKey = queryKeys.pendingConceptDetail(pendingKey);
    await queryClient.cancelQueries({ queryKey: selfKey });
    afterCancel();
    await queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] !== selfKey[0],
    });
  };

  const confirmMutation = useMutation({
    mutationFn: apiClient.confirmConcept,
    onSuccess: async (res) => {
      await finishAndInvalidate(() => {
        toast.success("概念已确认并落盘");
        onConfirmed(res.concept.id);
      });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "确认并落盘失败，请重试。");
    },
  });
  const rejectMutation = useMutation({
    mutationFn: apiClient.rejectConcept,
    onSuccess: async () => {
      await finishAndInvalidate(() => {
        toast.info("已忽略该待确认概念");
        onRejected();
      });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });
  return { confirmMutation, rejectMutation, isSettled };
}

/**
 * 待确认概念确认表单状态与 L0 预填逻辑：
 * - 首次到达 `draft_summary` 且用户未手工修改、当前简介为空时自动预填；
 * - query refetch 或详情刷新绝不覆盖用户已手工输入的简介草稿；
 * - 切换 `pendingKey` 或切库时重置表单与脏标记，防止跨概念/跨库串态；
 * - 提交失败（`onError`）绝不清空草稿。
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
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [removedEvidenceKeys, setRemovedEvidenceKeys] = useState<string[]>([]);
  // v2.0（ADR-095 ④）：所属知识域预填读侧推导的建议域；清空则确认时落默认域
  const [domainIds, setDomainIds] = useState<string[]>([]);

  const hydratedSessionRef = useRef<string | null>(null);
  const summaryDirtyRef = useRef(false);
  const summaryValueRef = useRef("");

  const conceptTypesQuery = useConceptTypesQuery();
  const conceptTypes = conceptTypesQuery.data?.items ?? [];
  const suggestedPropertyKeys =
    conceptTypes.find((item) => item.key === conceptType)?.suggested_property_keys ?? [];

  const handleSummaryChange = useCallback((next: string) => {
    summaryDirtyRef.current = true;
    summaryValueRef.current = next;
    setSummary(next);
  }, []);

  // 切待确认概念或切库时立即重置表单与脏状态，避免旧概念草稿串态
  useEffect(() => {
    void activeSessionKey;
    hydratedSessionRef.current = null;
    summaryDirtyRef.current = false;
    summaryValueRef.current = "";
    setName("");
    setConceptType(undefined);
    setSummary("");
    setKeyPoints([""]);
    setAliases([]);
    setTags([]);
    setPropertyRows([]);
    setRemovedEvidenceKeys([]);
    setDomainIds([]);
    setErrorMsg(null);
  }, [activeSessionKey]);

  useEffect(() => {
    const detail = detailQuery.data;
    if (!detail) return;
    if (detail.pending_key && detail.pending_key !== pendingKey) return;

    const prefillSummary = normalizeDraftSummary(detail.draft_summary);
    const canPrefillSummary =
      !summaryDirtyRef.current && summaryValueRef.current.trim() === "" && prefillSummary !== "";

    if (hydratedSessionRef.current !== activeSessionKey) {
      hydratedSessionRef.current = activeSessionKey;
      setName(detail.name);
      setConceptType(undefined);
      setDomainIds(detail.suggested_domain_ids ?? []);
      if (canPrefillSummary) {
        summaryValueRef.current = prefillSummary;
        setSummary(prefillSummary);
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
    if (canPrefillSummary) {
      summaryValueRef.current = prefillSummary;
      setSummary(prefillSummary);
    }
  }, [detailQuery.data, activeSessionKey, pendingKey, onTitleResolved]);

  const handleConfirm = useCallback(() => {
    const validated = validateAndBuildConceptInput({
      name,
      type: conceptType,
      summary,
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
    summary,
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

  const removedSet = useMemo(() => new Set(removedEvidenceKeys), [removedEvidenceKeys]);
  const visibleEvidence = useMemo(() => {
    const evidence = detailQuery.data?.evidence ?? [];
    return removedSet.size > 0
      ? evidence.filter((ev) => !removedSet.has(evidenceKey(ev)))
      : evidence;
  }, [detailQuery.data?.evidence, removedSet]);

  return {
    detailQuery,
    name,
    setName,
    conceptType,
    setConceptType,
    summary,
    handleSummaryChange,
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
