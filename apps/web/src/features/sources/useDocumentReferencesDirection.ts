import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { DocumentReferenceGroup, DocumentReferencesDirection } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const REF_PAGE_LIMIT = 20;

export interface DocumentReferencesDirectionState {
  groups: DocumentReferenceGroup[];
  documentCount: number;
  occurrenceCount: number;
  nextCursor: string | null;
  cursorInvalidated: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: unknown;
}

interface PaginationOverlay {
  extraGroups: DocumentReferenceGroup[];
  overrideDocumentCount: number | null;
  overrideOccurrenceCount: number | null;
  overrideNextCursor: string | null | undefined;
  cursorInvalidated: boolean;
  loadingMore: boolean;
}

const EMPTY_OVERLAY: PaginationOverlay = {
  extraGroups: [],
  overrideDocumentCount: null,
  overrideOccurrenceCount: null,
  overrideNextCursor: undefined,
  cursorInvalidated: false,
  loadingMore: false,
};

/**
 * 单方向文档自然引用状态（F5 / M37）：
 * - 首页接入 React Query（`queryKeys.documentReferences`），响应 `changes-poller`、排除目录、切库与权限变更的自动失效刷新；
 * - 续页请求绑定 `epochRef` + `AbortController`，首页刷新或切文档时原子清零并拦截迟到旧响应。
 */
export function useDocumentReferencesDirection(
  documentId: string,
  direction: DocumentReferencesDirection,
) {
  const [overlay, setOverlay] = useState<PaginationOverlay>(EMPTY_OVERLAY);
  const epochRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  const firstPageQuery = useQuery({
    queryKey: queryKeys.documentReferences(documentId, direction),
    queryFn: ({ signal }) =>
      passagesApiClient.getDocumentReferences(
        documentId,
        { direction, limit: REF_PAGE_LIMIT },
        { signal },
      ),
  });

  // 首页数据重取、切文档或出错时原子清零续页覆盖层并取消在途 loadMore，防止迟到旧响应复活。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 dataUpdatedAt / isError 响应 React Query 失效刷新
  useEffect(() => {
    epochRef.current += 1;
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    setOverlay(EMPTY_OVERLAY);
  }, [documentId, direction, firstPageQuery.dataUpdatedAt, firstPageQuery.isError]);

  useEffect(() => {
    return () => {
      epochRef.current += 1;
      loadMoreAbortRef.current?.abort();
    };
  }, []);

  const state = useMemo<DocumentReferencesDirectionState>(() => {
    if (firstPageQuery.isPending) {
      return {
        groups: [],
        documentCount: 0,
        occurrenceCount: 0,
        nextCursor: null,
        cursorInvalidated: false,
        loading: true,
        loadingMore: false,
        error: null,
      };
    }
    if (firstPageQuery.isError) {
      return {
        groups: [],
        documentCount: 0,
        occurrenceCount: 0,
        nextCursor: null,
        cursorInvalidated: false,
        loading: false,
        loadingMore: false,
        error: firstPageQuery.error,
      };
    }
    const base = firstPageQuery.data;
    const seen = new Set(base.items.map((g) => g.document_id));
    const mergedGroups = [
      ...base.items,
      ...overlay.extraGroups.filter((g) => !seen.has(g.document_id)),
    ];
    return {
      groups: mergedGroups,
      documentCount: overlay.overrideDocumentCount ?? base.document_count,
      occurrenceCount: overlay.overrideOccurrenceCount ?? base.occurrence_count,
      nextCursor:
        overlay.overrideNextCursor !== undefined ? overlay.overrideNextCursor : base.next_cursor,
      cursorInvalidated: overlay.cursorInvalidated || Boolean(base.cursor_invalidated),
      loading: false,
      loadingMore: overlay.loadingMore,
      error: null,
    };
  }, [
    firstPageQuery.isPending,
    firstPageQuery.isError,
    firstPageQuery.error,
    firstPageQuery.data,
    overlay,
  ]);

  const loadMore = useCallback(async () => {
    if (!state.nextCursor || state.loadingMore) return;
    const epoch = epochRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setOverlay((prev) => ({ ...prev, loadingMore: true }));
    try {
      const res = await passagesApiClient.getDocumentReferences(
        documentId,
        { direction, limit: REF_PAGE_LIMIT, cursor: state.nextCursor },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || epoch !== epochRef.current) return;
      if (res.cursor_invalidated) {
        setOverlay((prev) => ({
          ...prev,
          overrideNextCursor: null,
          cursorInvalidated: true,
          loadingMore: false,
        }));
        toast.warning("引用列表已更新，请重新加载");
        return;
      }
      setOverlay((prev) => {
        const seen = new Set(prev.extraGroups.map((g) => g.document_id));
        return {
          extraGroups: [...prev.extraGroups, ...res.items.filter((g) => !seen.has(g.document_id))],
          overrideDocumentCount: res.document_count,
          overrideOccurrenceCount: res.occurrence_count,
          overrideNextCursor: res.next_cursor,
          cursorInvalidated: false,
          loadingMore: false,
        };
      });
    } catch (err) {
      if (controller.signal.aborted || epoch !== epochRef.current) return;
      setOverlay((prev) => ({ ...prev, loadingMore: false }));
      toast.error(err instanceof Error ? err.message : "加载更多引用失败");
    }
  }, [documentId, direction, state.nextCursor, state.loadingMore]);

  const refresh = useCallback(() => {
    void firstPageQuery.refetch();
  }, [firstPageQuery]);

  return { state, loadMore, refresh };
}
