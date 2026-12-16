import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { PassageRecord, SearchConceptHit } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { SearchScopeTab } from "./search-workbench-helpers";

/** 纯函数：构造搜索去重缓存键。 */
export function buildSearchQueryKey(debouncedQuery: string, tutorialMode: boolean): string {
  return `${debouncedQuery}\0${tutorialMode ? "1" : "0"}`;
}

/** 纯函数：根据当前范围标签与选中 id 解析激活概念命中项。 */
export function resolveActiveConceptHit(
  scope: SearchScopeTab,
  concepts: readonly SearchConceptHit[],
  selectedConceptId: string,
): SearchConceptHit | null {
  if (scope === "passages" || scope === "documents" || !selectedConceptId) return null;
  return concepts.find((c) => (c.pending_key ?? c.id) === selectedConceptId) ?? null;
}

/** 纯函数：根据当前范围标签与选中 id 解析激活原段。 */
export function resolveActivePassage(
  scope: SearchScopeTab,
  passages: readonly PassageRecord[],
  selectedPassageId: string,
): PassageRecord | null {
  if (scope === "concepts" || scope === "documents" || !selectedPassageId) return null;
  return passages.find((p) => p.passage_id === selectedPassageId) ?? null;
}

export function useSearchMetadataLookups(selectedCertifiedId: string | null) {
  const conceptDetailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(selectedCertifiedId ?? ""),
    queryFn: () => apiClient.getConceptDetail(selectedCertifiedId ?? ""),
    enabled: selectedCertifiedId !== null,
  });
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: () => apiClient.listDomains(),
  });
  const conceptTypesQuery = useQuery({
    queryKey: ["concept-types"] as const,
    queryFn: () => apiClient.listConceptTypes(),
  });

  const domainNameById = useMemo(
    () => new Map((domainsQuery.data?.domains ?? []).map((d) => [d.id, d.name] as const)),
    [domainsQuery.data?.domains],
  );
  const conceptTypeLabelByKey = useMemo(
    () => new Map((conceptTypesQuery.data?.items ?? []).map((t) => [t.key, t.label] as const)),
    [conceptTypesQuery.data?.items],
  );

  return {
    conceptDetail: conceptDetailQuery.data ?? null,
    conceptDetailLoading: selectedCertifiedId !== null && conceptDetailQuery.isLoading,
    domainNameById,
    conceptTypeLabelByKey,
  };
}

export function useSearchWorkbenchSelection(
  scope: SearchScopeTab,
  concepts: SearchConceptHit[],
  passages: PassageRecord[],
  setScope: (next: SearchScopeTab) => void,
) {
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [selectedPassageId, setSelectedPassageId] = useState<string>("");
  const [expandedConceptIds, setExpandedConceptIds] = useState<Record<string, boolean>>({});

  const activeConceptHit = useMemo(
    () => resolveActiveConceptHit(scope, concepts, selectedConceptId),
    [concepts, scope, selectedConceptId],
  );

  const activePassage = useMemo(
    () => resolveActivePassage(scope, passages, selectedPassageId),
    [passages, scope, selectedPassageId],
  );

  const handleScopeChange = useCallback(
    (nextScope: SearchScopeTab) => {
      setScope(nextScope);
      if (nextScope === "concepts") setSelectedPassageId("");
      else if (nextScope === "passages") setSelectedConceptId("");
      else if (nextScope === "documents") {
        setSelectedConceptId("");
        setSelectedPassageId("");
      }
    },
    [setScope],
  );

  const clearSelection = useCallback(() => {
    setSelectedConceptId("");
    setSelectedPassageId("");
  }, []);
  const selectConcept = useCallback((conceptId: string) => {
    setSelectedPassageId("");
    setSelectedConceptId((prev) => (prev === conceptId ? "" : conceptId));
  }, []);
  const selectPassage = useCallback((passageId: string) => {
    setSelectedConceptId("");
    setSelectedPassageId((prev) => (prev === passageId ? "" : passageId));
  }, []);
  const toggleConceptExpand = useCallback((conceptId: string) => {
    setExpandedConceptIds((prev) => ({ ...prev, [conceptId]: !prev[conceptId] }));
  }, []);

  return {
    setSelectedConceptId,
    setSelectedPassageId,
    expandedConceptIds,
    activeConceptHit,
    activePassage,
    handleScopeChange,
    clearSelection,
    selectConcept,
    selectPassage,
    toggleConceptExpand,
  };
}
