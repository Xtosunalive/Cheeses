import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import type { PassageRecord, SearchConceptHit, SearchDocumentHit } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type SearchScopeTab, hitToConceptDisplayNode } from "./search-workbench-helpers";
import { useSearchWorkbenchPagination } from "./useSearchWorkbenchPagination";

const PAGE_LIMIT = 20;

function useSearchMetadataLookups(selectedCertifiedId: string | null) {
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

function useSearchWorkbenchSelection(
  scope: SearchScopeTab,
  concepts: SearchConceptHit[],
  passages: PassageRecord[],
  setScope: (next: SearchScopeTab) => void,
) {
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [selectedPassageId, setSelectedPassageId] = useState<string>("");
  const [expandedConceptIds, setExpandedConceptIds] = useState<Record<string, boolean>>({});

  const activeConceptHit = useMemo(() => {
    if (scope === "passages" || scope === "documents" || !selectedConceptId) return null;
    return concepts.find((c) => (c.pending_key ?? c.id) === selectedConceptId) ?? null;
  }, [concepts, scope, selectedConceptId]);

  const activePassage = useMemo(() => {
    if (scope === "concepts" || scope === "documents" || !selectedPassageId) return null;
    return passages.find((p) => p.passage_id === selectedPassageId) ?? null;
  }, [passages, scope, selectedPassageId]);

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

export function useSearchWorkbench(initialQuery: string) {
  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery.trim());
  const [scope, setScope] = useState<SearchScopeTab>("all");
  const [tutorialMode, setTutorialMode] = useState(false);

  const [documents, setDocuments] = useState<SearchDocumentHit[]>([]);
  const [documentsNextCursor, setDocumentsNextCursor] = useState<string | null>(null);
  const [concepts, setConcepts] = useState<SearchConceptHit[]>([]);
  const [conceptsNextCursor, setConceptsNextCursor] = useState<string | null>(null);
  const [passages, setPassages] = useState<PassageRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorInvalidated, setCursorInvalidated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const searchEpochRef = useRef(0);
  const lastQueryKeyRef = useRef<string>("");

  const sel = useSearchWorkbenchSelection(scope, concepts, passages, setScope);
  const pagination = useSearchWorkbenchPagination({
    debouncedQuery,
    tutorialMode,
    pageLimit: PAGE_LIMIT,
    searchEpochRef,
    documentsNextCursor,
    conceptsNextCursor,
    nextCursor,
    setDocuments,
    setDocumentsNextCursor,
    setConcepts,
    setConceptsNextCursor,
    setPassages,
    setNextCursor,
    setCursorInvalidated,
  });

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      setDebouncedQuery(initialQuery.trim());
    }
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick 用于手工重查刷新
  useEffect(() => {
    searchEpochRef.current += 1;
    const epoch = searchEpochRef.current;
    pagination.abortAllLoadMore();

    if (!debouncedQuery) {
      lastQueryKeyRef.current = "";
      abortRef.current?.abort();
      setDocuments([]);
      setDocumentsNextCursor(null);
      setConcepts([]);
      setConceptsNextCursor(null);
      setPassages([]);
      sel.setSelectedConceptId("");
      sel.setSelectedPassageId("");
      setNextCursor(null);
      setCursorInvalidated(false);
      setError(null);
      setLoading(false);
      return;
    }

    const queryKey = `${debouncedQuery}\0${tutorialMode ? "1" : "0"}`;
    const isSameQueryRefresh = lastQueryKeyRef.current === queryKey;
    lastQueryKeyRef.current = queryKey;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!isSameQueryRefresh) {
      setLoading(true);
      sel.setSelectedConceptId("");
      sel.setSelectedPassageId("");
    }
    setError(null);
    setCursorInvalidated(false);

    const searchCall = passagesApiClient.searchScoped
      ? passagesApiClient.searchScoped(
          { q: debouncedQuery, scope: "all", limit: PAGE_LIMIT },
          { signal: controller.signal },
        )
      : apiClient.search(debouncedQuery, PAGE_LIMIT, { signal: controller.signal });

    Promise.all([
      searchCall,
      passagesApiClient.searchPassages(
        { q: debouncedQuery, limit: PAGE_LIMIT, tutorial_mode: tutorialMode },
        { signal: controller.signal },
      ),
    ])
      .then(([searchRes, passageRes]) => {
        if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
        setDocuments(searchRes.documents ?? []);
        setDocumentsNextCursor(searchRes.documents_next_cursor ?? null);
        setConcepts(searchRes.concepts ?? []);
        setConceptsNextCursor(searchRes.concepts_next_cursor ?? null);
        setPassages(passageRes.items);
        setNextCursor(passageRes.next_cursor);
        setCursorInvalidated(
          Boolean(searchRes.cursor_invalidated || passageRes.cursor_invalidated),
        );
        sel.setSelectedConceptId((prev) =>
          prev && searchRes.concepts.some((c) => (c.pending_key ?? c.id) === prev) ? prev : "",
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
        setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted && epoch === searchEpochRef.current) setLoading(false);
      });

    return () => controller.abort();
  }, [debouncedQuery, tutorialMode, refreshTick, pagination.abortAllLoadMore]);

  const selectedCertifiedId =
    sel.activeConceptHit && !sel.activeConceptHit.pending_key ? sel.activeConceptHit.id : null;
  const meta = useSearchMetadataLookups(selectedCertifiedId);

  const conceptNodes = useMemo(
    () =>
      concepts.map((hit) =>
        hitToConceptDisplayNode(
          hit,
          hit.id === selectedCertifiedId ? meta.conceptDetail : null,
          meta.domainNameById,
        ),
      ),
    [concepts, selectedCertifiedId, meta.conceptDetail, meta.domainNameById],
  );
  const activeConceptNode =
    scope === "passages" || scope === "documents" || !sel.activeConceptHit
      ? null
      : (conceptNodes.find(
          (item) => item.id === (sel.activeConceptHit!.pending_key ?? sel.activeConceptHit!.id),
        ) ?? null);

  const refresh = useCallback(() => setRefreshTick((t) => t + 1), []);

  return {
    query,
    setQuery,
    debouncedQuery,
    scope,
    setScope: sel.handleScopeChange,
    tutorialMode,
    setTutorialMode,
    expandedConceptIds: sel.expandedConceptIds,
    toggleConceptExpand: sel.toggleConceptExpand,
    setSelectedConceptId: sel.selectConcept,
    selectPassage: sel.selectPassage,
    clearSelection: sel.clearSelection,
    documents,
    documentsNextCursor,
    conceptNodes,
    conceptsNextCursor,
    activeConceptNode: sel.activePassage ? null : activeConceptNode,
    activePassage: sel.activePassage,
    conceptDetail: meta.conceptDetail,
    conceptTypeLabelByKey: meta.conceptTypeLabelByKey,
    conceptDetailLoading: meta.conceptDetailLoading,
    passages,
    nextCursor,
    cursorInvalidated,
    loading,
    error,
    refresh,
    ...pagination,
  };
}
