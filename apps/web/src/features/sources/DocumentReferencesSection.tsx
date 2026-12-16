import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SidePanelSection } from "@/components/shell/SidePanel";
import { passagesApiClient } from "@/lib/api-client-passages";
import { toast } from "@/lib/toast";
import type {
  DocumentReferenceGroup,
  DocumentReferenceOccurrence,
  DocumentReferencesDirection,
} from "@cheeses/shared";
import { Alert, Button, Spin, Typography, theme } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

const REF_PAGE_LIMIT = 20;

interface DirectionState {
  groups: DocumentReferenceGroup[];
  documentCount: number;
  occurrenceCount: number;
  nextCursor: string | null;
  cursorInvalidated: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: unknown;
}

const EMPTY_STATE: DirectionState = {
  groups: [],
  documentCount: 0,
  occurrenceCount: 0,
  nextCursor: null,
  cursorInvalidated: false,
  loading: true,
  loadingMore: false,
  error: null,
};

function useDocumentReferencesDirection(
  documentId: string,
  direction: DocumentReferencesDirection,
) {
  const [state, setState] = useState<DirectionState>(EMPTY_STATE);
  const [refreshTick, setRefreshTick] = useState(0);
  const epochRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick 用于手工重试/重查
  useEffect(() => {
    epochRef.current += 1;
    const epoch = epochRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    setState((prev) => ({
      ...prev,
      loading: true,
      loadingMore: false,
      error: null,
      cursorInvalidated: false,
    }));

    passagesApiClient
      .getDocumentReferences(
        documentId,
        { direction, limit: REF_PAGE_LIMIT },
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted || epoch !== epochRef.current) return;
        setState({
          groups: res.items,
          documentCount: res.document_count,
          occurrenceCount: res.occurrence_count,
          nextCursor: res.next_cursor,
          cursorInvalidated: Boolean(res.cursor_invalidated),
          loading: false,
          loadingMore: false,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || epoch !== epochRef.current) return;
        setState({
          ...EMPTY_STATE,
          loading: false,
          error: err,
        });
      });

    return () => controller.abort();
  }, [documentId, direction, refreshTick]);

  const loadMore = useCallback(async () => {
    if (!state.nextCursor || state.loadingMore) return;
    const epoch = epochRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setState((prev) => ({ ...prev, loadingMore: true }));
    try {
      const res = await passagesApiClient.getDocumentReferences(
        documentId,
        { direction, limit: REF_PAGE_LIMIT, cursor: state.nextCursor },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || epoch !== epochRef.current) return;
      if (res.cursor_invalidated) {
        setState((prev) => ({
          ...prev,
          nextCursor: null,
          cursorInvalidated: true,
          loadingMore: false,
        }));
        toast.warning("引用列表已更新，请重新加载");
        return;
      }
      setState((prev) => {
        const seen = new Set(prev.groups.map((g) => g.document_id));
        return {
          ...prev,
          groups: [...prev.groups, ...res.items.filter((g) => !seen.has(g.document_id))],
          documentCount: res.document_count,
          occurrenceCount: res.occurrence_count,
          nextCursor: res.next_cursor,
          loadingMore: false,
        };
      });
    } catch (err) {
      if (controller.signal.aborted || epoch !== epochRef.current) return;
      setState((prev) => ({ ...prev, loadingMore: false }));
      toast.error(err instanceof Error ? err.message : "加载更多引用失败");
    }
  }, [documentId, direction, state.nextCursor, state.loadingMore]);

  const refresh = useCallback(() => setRefreshTick((t) => t + 1), []);
  return { state, loadMore, refresh };
}

interface ReferenceDirectionBlockProps {
  title: string;
  emptyText: string;
  direction: DocumentReferencesDirection;
  state: DirectionState;
  onRetry: () => void;
  onLoadMore: () => Promise<void>;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
}

function ReferenceDirectionBlock({
  title,
  emptyText,
  direction,
  state,
  onRetry,
  onLoadMore,
  onOpenDocument,
  onJumpCurrentLine,
}: ReferenceDirectionBlockProps) {
  const { token } = theme.useToken();
  const countLabel =
    !state.loading && !state.error
      ? `${state.documentCount} 篇 ${state.occurrenceCount} 处`
      : undefined;

  const handleOccurrenceClick = (
    group: DocumentReferenceGroup,
    occ: DocumentReferenceOccurrence,
  ) => {
    if (direction === "incoming") {
      onOpenDocument?.(group.document_id, occ.source_line);
      return;
    }
    if (occ.target_subpath_missing) {
      toast.info("目标章节或块位置已失效，已打开原文件");
      onOpenDocument?.(group.document_id);
      return;
    }
    onOpenDocument?.(group.document_id, occ.target_line ?? undefined);
  };

  return (
    <SidePanelSection
      title={title}
      variant="flush"
      extra={
        countLabel ? (
          <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
            {countLabel}
          </span>
        ) : undefined
      }
      testId={`doc-references-${direction}`}
    >
      {state.cursorInvalidated ? (
        <Alert
          type="warning"
          showIcon
          message="引用列表已更新，请重新加载。"
          action={
            <Button size="small" onClick={onRetry} data-testid={`doc-ref-refresh-${direction}`}>
              重新加载
            </Button>
          }
        />
      ) : null}

      {state.loading ? (
        <div className="flex justify-center py-3" data-testid={`doc-ref-loading-${direction}`}>
          <Spin size="small" />
        </div>
      ) : state.error ? (
        <QueryErrorState error={state.error} onRetry={onRetry} compact />
      ) : state.groups.length === 0 ? (
        <div
          className="micro py-1"
          style={{ color: token.colorTextTertiary }}
          data-testid={`doc-ref-empty-${direction}`}
        >
          {emptyText}
        </div>
      ) : (
        <div className="space-y-2.5">
          {state.groups.map((group) => (
            <div
              key={group.document_id}
              className="rounded-[8px] px-2.5 py-2"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
              data-testid={`doc-ref-group-${direction}-${group.document_id}`}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenDocument?.(group.document_id)}
                  className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left"
                >
                  <Typography.Text strong style={{ color: token.colorText }}>
                    {group.title || group.relative_path}
                  </Typography.Text>
                </button>
                <span
                  className="micro shrink-0 tabular-nums"
                  style={{ color: token.colorTextTertiary }}
                >
                  {group.occurrences.length} 处
                </span>
              </div>
              <div className="micro truncate font-mono" style={{ color: token.colorTextTertiary }}>
                {group.relative_path}
              </div>

              <div className="mt-1.5 space-y-1">
                {group.occurrences.map((occ) => (
                  <div
                    key={`${occ.source_line}-${occ.source_column}-${occ.source_offset}`}
                    className="flex items-start gap-1.5"
                  >
                    {direction === "outgoing" && onJumpCurrentLine ? (
                      <button
                        type="button"
                        onClick={() => onJumpCurrentLine(occ.source_line)}
                        title="定位本文引用行"
                        className="micro shrink-0 cursor-pointer rounded border-0 px-1 py-0.5 font-mono"
                        style={{
                          background: token.colorBgContainer,
                          color: token.colorTextTertiary,
                        }}
                      >
                        L{occ.source_line}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => handleOccurrenceClick(group, occ)}
                      className="micro min-w-0 flex-1 cursor-pointer rounded border-0 bg-transparent px-1 py-0.5 text-left transition-colors"
                      style={{ color: token.colorTextSecondary }}
                      data-testid={`doc-ref-occ-${direction}-${group.document_id}-${occ.source_line}`}
                    >
                      {direction === "incoming" ? (
                        <span
                          className="mr-1.5 font-mono"
                          style={{ color: token.colorTextTertiary }}
                        >
                          L{occ.source_line}
                        </span>
                      ) : null}
                      <span className="line-clamp-2">{occ.excerpt || occ.raw_target}</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {state.nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button
                size="small"
                loading={state.loadingMore}
                onClick={() => void onLoadMore()}
                data-testid={`doc-ref-load-more-${direction}`}
              >
                加载更多
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </SidePanelSection>
  );
}

export interface DocumentReferencesSectionProps {
  documentId: string;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
}

/**
 * 文档自然引用检查器分区（M37 / 剧本 27）：
 * 「本文引用」（outgoing）与「反向引用」（incoming）独立加载、失败重试、空态与分页续读。
 */
export function DocumentReferencesSection({
  documentId,
  onOpenDocument,
  onJumpCurrentLine,
}: DocumentReferencesSectionProps) {
  const outgoing = useDocumentReferencesDirection(documentId, "outgoing");
  const incoming = useDocumentReferencesDirection(documentId, "incoming");

  return (
    <>
      <ReferenceDirectionBlock
        title="本文引用"
        emptyText="本文暂无指向其他文档的自然链接"
        direction="outgoing"
        state={outgoing.state}
        onRetry={outgoing.refresh}
        onLoadMore={outgoing.loadMore}
        onOpenDocument={onOpenDocument}
        onJumpCurrentLine={onJumpCurrentLine}
      />
      <ReferenceDirectionBlock
        title="反向引用"
        emptyText="暂无其他文档引用本文"
        direction="incoming"
        state={incoming.state}
        onRetry={incoming.refresh}
        onLoadMore={incoming.loadMore}
        onOpenDocument={onOpenDocument}
      />
    </>
  );
}
