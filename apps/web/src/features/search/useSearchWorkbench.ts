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
    if (!debouncedQuery) {
      abortRef.current?.abort();
      setConcepts([]);
      setPassages([]);
      setNextCursor(null);
      setCursorInvalidated(false);
      setError(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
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
        const firstConcept = searchRes.concepts[0];
        setSelectedConceptId((prev) =>
          searchRes.concepts.some((c) => (c.pending_key ?? c.id) === prev)
            ? prev
            : (firstConcept?.pending_key ?? firstConcept?.id ?? ""),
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

  const activeConceptHit = useMemo(
    () =>
      concepts.find((c) => (c.pending_key ?? c.id) === selectedConceptId) ?? concepts[0] ?? null,
    [concepts, selectedConceptId],
  );

  const selectedCertifiedId =
    activeConceptHit && !activeConceptHit.pending_key ? activeConceptHit.id : null;

  const conceptDetailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(selectedCertifiedId ?? ""),
    queryFn: () => apiClient.getConceptDetail(selectedCertifiedId ?? ""),
    enabled: selectedCertifiedId !== null,
  });

  const conceptNodes = useMemo(
    () =>
      concepts.map((hit) =>
        hitToConceptDisplayNode(
          hit,
          hit.id === selectedCertifiedId ? (conceptDetailQuery.data ?? null) : null,
        ),
      ),
    [concepts, selectedCertifiedId, conceptDetailQuery.data],
  );

  const activeConceptNode =
    conceptNodes.find(
      (item) => item.id === (activeConceptHit?.pending_key ?? activeConceptHit?.id),
    ) ??
    conceptNodes[0] ??
    null;

  const refresh = useCallback(() => setRefreshTick((t) => t + 1), []);

  const toggleConceptExpand = useCallback((conceptId: string) => {
    setExpandedConceptIds((prev) => ({
      ...prev,
      [conceptId]: !prev[conceptId],
    }));
  }, []);

  const handleLoadMore = useCallback(async () => {
    if (!debouncedQuery || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await passagesApiClient.searchPassages({
        q: debouncedQuery,
        limit: PAGE_LIMIT,
        cursor: nextCursor,
        tutorial_mode: tutorialMode,
      });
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
      toast.error(err instanceof Error ? err.message : "加载更多原段失败");
    } finally {
      setLoadingMore(false);
    }
  }, [debouncedQuery, nextCursor, loadingMore, tutorialMode]);

  const handleMarkLink = useCallback(
    async (passage: PassageRecord, relationType: PassageLinkRelationType) => {
      const counterpart = passages.find((p) => p.passage_id !== passage.passage_id);
      if (!counterpart) {
        toast.info("当前仅 1 条原段，需至少 2 条不同原段才可建立关联");
        return;
      }
      try {
        await passagesApiClient.createPassageLink({
          relation_type: relationType,
          source: buildPassageAnchor(counterpart),
          target: buildPassageAnchor(passage),
        });
        toast.success(`已标为${PASSAGE_LINK_RELATION_LABELS[relationType]}`);
        setRefreshTick((t) => t + 1);
        await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "标记原段关联失败");
      }
    },
    [passages, queryClient],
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
    setScope,
    tutorialMode,
    setTutorialMode,
    expandedConceptIds,
    toggleConceptExpand,
    setSelectedConceptId,
    conceptNodes,
    activeConceptNode,
    conceptDetail: conceptDetailQuery.data ?? null,
    conceptDetailLoading: selectedCertifiedId !== null && conceptDetailQuery.isLoading,
    passages,
    nextCursor,
    cursorInvalidated,
    loading,
    loadingMore,
    error,
    refresh,
    handleLoadMore,
    handleMarkLink,
    handleUndoLink,
  };
}
