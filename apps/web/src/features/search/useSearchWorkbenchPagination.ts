import { passagesApiClient } from "@/lib/api-client-passages";
import { toast } from "@/lib/toast";
import type { PassageRecord, SearchConceptHit, SearchDocumentHit } from "@cheeses/shared";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from "react";

interface UseSearchWorkbenchPaginationParams {
  debouncedQuery: string;
  tutorialMode: boolean;
  pageLimit: number;
  searchEpochRef: MutableRefObject<number>;
  documentsNextCursor: string | null;
  conceptsNextCursor: string | null;
  nextCursor: string | null;
  setDocuments: Dispatch<SetStateAction<SearchDocumentHit[]>>;
  setDocumentsNextCursor: Dispatch<SetStateAction<string | null>>;
  setConcepts: Dispatch<SetStateAction<SearchConceptHit[]>>;
  setConceptsNextCursor: Dispatch<SetStateAction<string | null>>;
  setPassages: Dispatch<SetStateAction<PassageRecord[]>>;
  setNextCursor: Dispatch<SetStateAction<string | null>>;
  setCursorInvalidated: Dispatch<SetStateAction<boolean>>;
}

/**
 * 搜索工作台三类独立游标续读 Hook（M37 / #126 / #132）：
 * 文档、概念、原段各自持有独立 AbortController 与 loading 状态，共享 epoch 防过期响应覆盖。
 */
export function useSearchWorkbenchPagination({
  debouncedQuery,
  tutorialMode,
  pageLimit,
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
}: UseSearchWorkbenchPaginationParams) {
  const [loadingMore, setLoadingMore] = useState(false);
  const [documentsLoadingMore, setDocumentsLoadingMore] = useState(false);
  const [conceptsLoadingMore, setConceptsLoadingMore] = useState(false);

  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadMoreDocsAbortRef = useRef<AbortController | null>(null);
  const loadMoreConceptsAbortRef = useRef<AbortController | null>(null);

  const abortAllLoadMore = useCallback(() => {
    loadMoreAbortRef.current?.abort();
    loadMoreDocsAbortRef.current?.abort();
    loadMoreConceptsAbortRef.current?.abort();
    setLoadingMore(false);
    setDocumentsLoadingMore(false);
    setConceptsLoadingMore(false);
  }, []);

  const handleLoadMoreDocuments = useCallback(async () => {
    if (!debouncedQuery || !documentsNextCursor || documentsLoadingMore) return;
    const epoch = searchEpochRef.current;
    loadMoreDocsAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreDocsAbortRef.current = controller;
    setDocumentsLoadingMore(true);
    try {
      const res = await passagesApiClient.searchScoped(
        { q: debouncedQuery, scope: "documents", limit: pageLimit, cursor: documentsNextCursor },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      if (res.cursor_invalidated) {
        setCursorInvalidated(true);
        setDocumentsNextCursor(null);
        toast.warning("索引已更新或知识库已切换，请重新查询");
        return;
      }
      setDocuments((prev) => {
        const seen = new Set(prev.map((d) => d.id));
        return [...prev, ...res.documents.filter((d) => !seen.has(d.id))];
      });
      setDocumentsNextCursor(res.documents_next_cursor ?? null);
    } catch (err) {
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      toast.error(err instanceof Error ? err.message : "加载更多文档失败");
    } finally {
      if (!controller.signal.aborted && epoch === searchEpochRef.current) {
        setDocumentsLoadingMore(false);
      }
    }
  }, [
    debouncedQuery,
    documentsNextCursor,
    documentsLoadingMore,
    pageLimit,
    searchEpochRef,
    setCursorInvalidated,
    setDocuments,
    setDocumentsNextCursor,
  ]);

  const handleLoadMoreConcepts = useCallback(async () => {
    if (!debouncedQuery || !conceptsNextCursor || conceptsLoadingMore) return;
    const epoch = searchEpochRef.current;
    loadMoreConceptsAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreConceptsAbortRef.current = controller;
    setConceptsLoadingMore(true);
    try {
      const res = await passagesApiClient.searchScoped(
        { q: debouncedQuery, scope: "concepts", limit: pageLimit, cursor: conceptsNextCursor },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      if (res.cursor_invalidated) {
        setCursorInvalidated(true);
        setConceptsNextCursor(null);
        toast.warning("索引已更新或知识库已切换，请重新查询");
        return;
      }
      setConcepts((prev) => {
        const seen = new Set(prev.map((c) => c.pending_key ?? c.id));
        return [...prev, ...res.concepts.filter((c) => !seen.has(c.pending_key ?? c.id))];
      });
      setConceptsNextCursor(res.concepts_next_cursor ?? null);
    } catch (err) {
      if (controller.signal.aborted || epoch !== searchEpochRef.current) return;
      toast.error(err instanceof Error ? err.message : "加载更多概念失败");
    } finally {
      if (!controller.signal.aborted && epoch === searchEpochRef.current) {
        setConceptsLoadingMore(false);
      }
    }
  }, [
    debouncedQuery,
    conceptsNextCursor,
    conceptsLoadingMore,
    pageLimit,
    searchEpochRef,
    setConcepts,
    setConceptsNextCursor,
    setCursorInvalidated,
  ]);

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
          limit: pageLimit,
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
  }, [
    debouncedQuery,
    nextCursor,
    loadingMore,
    pageLimit,
    searchEpochRef,
    setCursorInvalidated,
    setNextCursor,
    setPassages,
    tutorialMode,
  ]);

  return {
    loadingMore,
    documentsLoadingMore,
    conceptsLoadingMore,
    abortAllLoadMore,
    handleLoadMoreDocuments,
    handleLoadMoreConcepts,
    handleLoadMore,
  };
}
