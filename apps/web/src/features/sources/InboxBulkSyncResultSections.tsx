import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { queryKeys } from "@/lib/query-keys";
import { type ListConceptsResponse, isOutdatedCard } from "@cheeses/shared";
import type { DocumentListItem } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Collapse, Progress, theme } from "antd";
import type { BulkSyncFailure } from "./useInboxBulkSync";

export function SyncStatusDot({ tone }: { readonly tone: "success" | "warning" | "error" }) {
  const { token } = theme.useToken();
  const color =
    tone === "success"
      ? token.colorSuccess
      : tone === "warning"
        ? token.colorWarning
        : token.colorError;
  return (
    <span
      aria-hidden="true"
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  );
}

function countOutdatedCards(data: ListConceptsResponse) {
  return data.items.filter(isOutdatedCard).length;
}

/** 仅在结果区挂载，复用未筛选的概念总览；同步结束已使旧列表失效。 */
export function PendingReviewCount() {
  const { token } = theme.useToken();
  const count = useQuery({
    queryKey: queryKeys.concepts({ status: "all" }),
    queryFn: () => apiClient.listConcepts({ status: "all" }),
    select: countOutdatedCards,
    refetchOnMount: (query) => query.state.isInvalidated,
  });
  if (count.isFetching || count.isPending) return <span>正在核对引用…</span>;
  if (count.isError)
    return (
      <Button size="small" onClick={() => void count.refetch()}>
        重新获取待核对数
      </Button>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      <SyncStatusDot tone="warning" />
      <span
        className="tabular-nums"
        style={{ color: token.colorTextSecondary }}
        data-testid="inbox-sync-pending-review-count"
      >
        {count.data} 条引用待核对
      </span>
    </span>
  );
}

export function SyncProgressBanner({
  done,
  total,
  onCancel,
}: {
  readonly done: number;
  readonly total: number;
  readonly onCancel: () => void;
}) {
  const { token } = theme.useToken();
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div
      className="flex items-center justify-between gap-4 rounded-[8px] px-3.5 py-2.5"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="inbox-sync-progress"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          className="micro shrink-0 font-medium tabular-nums"
          style={{ color: token.colorText }}
        >
          {`正在同步 ${done} / ${total}`}
        </span>
        <div className="min-w-0 flex-1">
          <Progress
            percent={percent}
            showInfo={false}
            size="small"
            strokeColor={token.colorPrimary}
          />
        </div>
      </div>
      <Button size="small" onClick={onCancel} data-testid="inbox-sync-cancel">
        取消
      </Button>
    </div>
  );
}

export function SyncFailedList({
  failures,
  busy,
  onRetry,
}: {
  readonly failures: readonly BulkSyncFailure[];
  readonly busy: boolean;
  readonly onRetry: (document: DocumentListItem) => void;
}) {
  const { token } = theme.useToken();
  if (failures.length === 0) return null;
  return (
    <section className="space-y-2.5" data-testid="inbox-sync-failed-section">
      <DetailSectionLabel label="同步失败" meta={failures.length} />
      <div
        className="overflow-hidden rounded-[10px]"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      >
        {failures.map((item, index) => (
          <div
            key={item.document.id}
            className="flex flex-wrap items-center justify-between gap-4 px-4 py-3"
            style={index > 0 ? { borderTop: `1px solid ${token.colorBorderSecondary}` } : undefined}
            data-testid="inbox-sync-failed-item"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2">
                <SyncStatusDot tone="error" />
                <span className="font-medium" style={{ color: token.colorText }}>
                  {displayFileName(item.document.title || item.document.relative_path)}
                </span>
                <span
                  className="micro truncate font-mono"
                  style={{ color: token.colorTextTertiary }}
                >
                  {displayFileName(item.document.relative_path)}
                </span>
              </div>
              <div className="micro pl-3.5" style={{ color: token.colorErrorText }}>
                {item.reason}
              </div>
            </div>
            <Button
              size="small"
              disabled={busy}
              onClick={() => onRetry(item.document)}
              data-testid={`inbox-sync-retry-${item.document.id}`}
            >
              重试
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SyncedDocsSection({ synced }: { readonly synced: readonly DocumentListItem[] }) {
  const { token } = theme.useToken();
  if (synced.length === 0) return null;
  return (
    <section className="space-y-2" data-testid="inbox-sync-synced-section">
      <Collapse
        size="small"
        defaultActiveKey={["synced-docs"]}
        items={[
          {
            key: "synced-docs",
            label: (
              <div className="flex items-center gap-2">
                <SyncStatusDot tone="success" />
                <span className="font-medium" style={{ color: token.colorTextSecondary }}>
                  已同步文档
                </span>
              </div>
            ),
            children: (
              <div className="space-y-2">
                {synced.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-1"
                  >
                    <span className="min-w-0 font-medium" style={{ color: token.colorText }}>
                      {displayFileName(doc.title || doc.relative_path)}
                    </span>
                    <span
                      className="micro shrink-0 font-mono"
                      style={{ color: token.colorTextTertiary }}
                    >
                      {displayFileName(doc.relative_path)}
                    </span>
                  </div>
                ))}
              </div>
            ),
          },
        ]}
      />
    </section>
  );
}
