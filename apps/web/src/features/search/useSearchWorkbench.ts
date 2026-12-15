import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { PassageLinkRelationType, PassageRecord, SearchConceptHit } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PASSAGE_LINK_RELATION_LABELS,
  type SearchScopeTab,
  buildPassageAnchor,
  hitToConceptDisplayNode,
} from "./search-workbench-helpers";

const PAGE_LIMIT = 20;

export function useSearchWorkbench(initialQuery: string) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery.trim());
  const [scope, setScope] = useState<SearchScopeTab>("all");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [selectedPassageId, setSelectedPassageId] = useState<string>("");
  const [expandedConceptIds, setExpandedConceptIds] = useState<Record<string, boolean>>({});

  const [concepts, setConcepts] = useState<SearchConceptHit[]>([]);
  const [passages, setPassages] = useState<PassageRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorInvalidated, setCursorInvalidated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const searchEpochRef = useRef(0);
  const lastQueryKeyRef = useRef<string>("");

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      setDebouncedQuery(initialQuery.trim());
    }
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick 用于手工重查刷新
  useEffect(() => {
    searchEpochRef.current += 1;
    loadMoreAbortRef.current?.abort();
    setLoadingMore(false);

    if (!debouncedQuery) {
      lastQueryKeyRef.current = "";
      abortRef.current?.abort();
      setConcepts([]);
      setPassages([]);
      setSelectedConceptId("");
      setSelectedPassageId("");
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
      setSelectedConceptId("");
      setSelectedPassageId("");
    }
    setError(null);
    setCursorInvalidated(false);

    Promise.all([
      apiClient.search(debouncedQuery, PAGE_LIMIT, { signal: controller.signal }),
      passagesApiClient.searchPassages(
        { q: debouncedQuery, limit: PAGE_LIMIT, tutorial_mode: tutorialMode },
        { signal: controller.signal },
      ),
    ])
      .then(([searchRes, passageRes]) => {
        if (controller.signal.aborted) return;
        setConcepts(searchRes.concepts);
        setPassages(passageRes.items);
        setNextCursor(passageRes.next_cursor);
        setCursorInvalidated(Boolean(passageRes.cursor_invalidated));
        setSelectedConceptId((prev) =>
          prev && searchRes.concepts.some((c) => (c.pending_key ?? c.id) === prev) ? prev : "",
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [debouncedQuery, tutorialMode, refreshTick]);

  const activeConceptHit = useMemo(() => {
    if (scope === "passages" || !selectedConceptId) return null;
    return concepts.find((c) => (c.pending_key ?? c.id) === selectedConceptId) ?? null;
  }, [concepts, scope, selectedConceptId]);

  const selectedCertifiedId =
    activeConceptHit && !activeConceptHit.pending_key ? activeConceptHit.id : null;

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

  const handleScopeChange = useCallback((nextScope: SearchScopeTab) => {
    setScope(nextScope);
    if (nextScope === "concepts") {
      setSelectedPassageId("");
    } else if (nextScope === "passages") {
      setSelectedConceptId("");
    }
  }, []);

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

  const activePassage = useMemo(() => {
    if (scope === "concepts" || !selectedPassageId) return null;
    return passages.find((p) => p.passage_id === selectedPassageId) ?? null;
  }, [passages, scope, selectedPassageId]);

  const conceptNodes = useMemo(
    () =>
      concepts.map((hit) =>
        hitToConceptDisplayNode(
          hit,
          hit.id === selectedCertifiedId ? (conceptDetailQuery.data ?? null) : null,
          domainNameById,
        ),
      ),
    [concepts, selectedCertifiedId, conceptDetailQuery.data, domainNameById],
  );

  const activeConceptNode =
    scope === "passages" || !activeConceptHit
      ? null
      : (conceptNodes.find(
          (item) => item.id === (activeConceptHit.pending_key ?? activeConceptHit.id),
        ) ?? null);

  const refresh = useCallback(() => setRefreshTick((t) => t + 1), []);

  const toggleConceptExpand = useCallback((conceptId: string) => {
    setExpandedConceptIds((prev) => ({
      ...prev,
      [conceptId]: !prev[conceptId],
    }));
  }, []);

  const handleLoadMore = useCallback(async () => {
    if (!debouncedQuery || !nextCursor || loadingMore) return;
    const epoch = searchEpochRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMore(true);
    try {
      const res = await passagesApiClient.searchPassages(
        {
          q: debouncedQuery,
          limit: PAGE_LIMIT,
          cursor: nextCursor,
          tutorial_mode: tutorialMode,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      if (res.cursor_invalidated) {
        setCursorInvalidated(true);
        setNextCursor(null);
        toast.warning("索引已更新或知识库已切换，请重新查询");
        return;
      }
      setPassages((prev) => {
        const seen = new Set(prev.map((p) => p.passage_id));
        return [...prev, ...res.items.filter((p) => !seen.has(p.passage_id))];
      });
      setNextCursor(res.next_cursor);
    } catch (err) {
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      toast.error(err instanceof Error ? err.message : "加载更多原段失败");
    } finally {
      if (!controller.signal.aborted && epoch === searchEpochRef.current) {
        setLoadingMore(false);
      }
    }
  }, [debouncedQuery, nextCursor, loadingMore, tutorialMode]);

  const handleMarkFollowup = useCallback(
    async (
      sourcePassage: PassageRecord,
      targetPassage: PassageRecord,
      relationType: PassageLinkRelationType,
    ) => {
      try {
        await passagesApiClient.createPassageLink({
          relation_type: relationType,
          source: buildPassageAnchor(sourcePassage),
          target: buildPassageAnchor(targetPassage),
        });
        const peerName = sourcePassage.document_title || sourcePassage.relative_path;
        toast.success(
          `已标为${PASSAGE_LINK_RELATION_LABELS[relationType]}，原记录：「${peerName} L${sourcePassage.start_line}」`,
        );
        setRefreshTick((t) => t + 1);
        await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "标记原段关联失败");
      }
    },
    [queryClient],
  );

  const handleUndoLink = useCallback(
    async (linkId: string) => {
      try {
        await passagesApiClient.deletePassageLink(linkId);
        toast.success("已撤销关联");
        setRefreshTick((t) => t + 1);
        await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "撤销原段关联失败");
      }
    },
    [queryClient],
  );

  return {
    query,
    setQuery,
    debouncedQuery,
    scope,
    setScope: handleScopeChange,
    tutorialMode,
    setTutorialMode,
    expandedConceptIds,
    toggleConceptExpand,
    setSelectedConceptId: selectConcept,
    selectPassage,
    clearSelection,
    conceptNodes,
    activeConceptNode: activePassage ? null : activeConceptNode,
    activePassage,
    conceptDetail: conceptDetailQuery.data ?? null,
    conceptTypeLabelByKey,
    conceptDetailLoading: selectedCertifiedId !== null && conceptDetailQuery.isLoading,
    passages,
    nextCursor,
    cursorInvalidated,
    loading,
    loadingMore,
    error,
    refresh,
    handleLoadMore,
    handleMarkFollowup,
    handleUndoLink,
  };
}
