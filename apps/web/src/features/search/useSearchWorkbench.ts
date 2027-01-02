import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import type {
  PassageRecord,
  PassageSearchDegradedReason,
  SearchConceptHit,
  SearchDocumentHit,
} from "@cheeses/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type SearchScopeTab, hitToConceptDisplayNode } from "./search-workbench-helpers";
import { useSearchWorkbenchPagination } from "./useSearchWorkbenchPagination";
import {
  buildSearchQueryKey,
  useSearchMetadataLookups,
  useSearchWorkbenchSelection,
} from "./useSearchWorkbenchSelection";

const PAGE_LIMIT = 20;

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
  const [passageDegradedReason, setPassageDegradedReason] = useState<
    PassageSearchDegradedReason | undefined
  >(undefined);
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

  const prevInitialQueryRef = useRef(initialQuery);
  useEffect(() => {
    if (prevInitialQueryRef.current === initialQuery) return;
    prevInitialQueryRef.current = initialQuery;
    setQuery(initialQuery);
    setDebouncedQuery(initialQuery.trim());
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
      setPassageDegradedReason(undefined);
      sel.setSelectedConceptId("");
      sel.setSelectedPassageId("");
      setNextCursor(null);
      setCursorInvalidated(false);
      setError(null);
      setLoading(false);
      return;
    }

    const queryKey = buildSearchQueryKey(debouncedQuery, tutorialMode);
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
    setPassageDegradedReason(undefined);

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
        setPassageDegradedReason(passageRes.degraded_reason);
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
    passageDegradedReason,
    nextCursor,
    cursorInvalidated,
    loading,
    error,
    refresh,
    ...pagination,
  };
}
