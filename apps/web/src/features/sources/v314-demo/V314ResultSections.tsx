import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { displayFileName } from "@/lib/file-name";
import { Button, Collapse, theme } from "antd";
import { V314StatusDot } from "./V314SharedBlocks";
import {
  DEMO_PENDING_REVIEW_ITEMS,
  DEMO_SYNC_SUMMARY,
  type DemoFailedDocItem,
  type DemoSyncedDocItem,
} from "./v314-demo-data";

export function SyncSummaryBanner({
  syncedDocsCount,
  failedCount,
  retrying,
  onGoToReview,
  onRetryFailed,
}: {
  readonly syncedDocsCount: number;
  readonly failedCount: number;
  readonly retrying: boolean;
  readonly onGoToReview: () => void;
  readonly onRetryFailed: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <section
      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="sync-result-summary"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <V314StatusDot tone="success" />
          <span className="tabular-nums" style={{ color: token.colorText }}>
            {`已同步 ${syncedDocsCount} 篇`}
          </span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <V314StatusDot tone="warning" />
          <span className="tabular-nums" style={{ color: token.colorTextSecondary }}>
            {`${DEMO_SYNC_SUMMARY.pendingReviewRefs} 条引用待核对`}
          </span>
        </span>
        {failedCount > 0 ? (
          <span className="inline-flex items-center gap-1.5">
            <V314StatusDot tone="error" />
            <span className="tabular-nums" style={{ color: token.colorErrorText }}>
              {`${failedCount} 篇失败`}
            </span>
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button size="small" type="primary" onClick={onGoToReview}>
          去处理
        </Button>
        {failedCount > 0 ? (
          <Button size="small" loading={retrying} onClick={onRetryFailed}>
            重试失败项
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export function PendingReviewSection({ onGoToReview }: { readonly onGoToReview: () => void }) {
  const { token } = theme.useToken();
  return (
    <section className="space-y-2.5" data-testid="pending-review-section">
      <DetailSectionLabel label="待核对的原文引用" meta={DEMO_PENDING_REVIEW_ITEMS.length} />
      <div
        className="overflow-hidden rounded-[10px]"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      >
        {DEMO_PENDING_REVIEW_ITEMS.map((item, idx) => (
          <div
            key={item.id}
            className="flex items-start justify-between gap-4 px-4 py-3"
            style={idx > 0 ? { borderTop: `1px solid ${token.colorBorderSecondary}` } : undefined}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <V314StatusDot tone="warning" />
                <span className="font-medium" style={{ color: token.colorText }}>
                  {item.conceptName}
                </span>
                <span className="micro" style={{ color: token.colorTextTertiary }}>
                  {`${item.documentTitle}（初始位置：第 ${item.lineNo} 行）`}
                </span>
                <span
                  className="micro rounded-full px-2 py-0.5"
                  style={{
                    background: token.colorFillQuaternary,
                    color: token.colorTextSecondary,
                  }}
                >
                  {item.reason}
                </span>
              </div>
              <p className="micro m-0 truncate" style={{ color: token.colorTextSecondary }}>
                {item.excerpt}
              </p>
            </div>
            <Button size="small" className="shrink-0" onClick={onGoToReview}>
              查看
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SyncFailedSection({
  failedItems,
  retryingId,
  onRetryItem,
}: {
  readonly failedItems: readonly DemoFailedDocItem[];
  readonly retryingId: string | null;
  readonly onRetryItem: (id: string) => void;
}) {
  const { token } = theme.useToken();
  if (failedItems.length === 0) {
    return null;
  }

  return (
    <section className="space-y-2.5" data-testid="sync-failed-section">
      <DetailSectionLabel label="同步失败" meta={failedItems.length} />
      <div
        className="overflow-hidden rounded-[10px]"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      >
        {failedItems.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-4 px-4 py-3"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2">
                <V314StatusDot tone="error" />
                <span className="font-medium" style={{ color: token.colorText }}>
                  {item.documentTitle}
                </span>
                <span
                  className="micro truncate font-mono"
                  style={{ color: token.colorTextTertiary }}
                >
                  {displayFileName(item.relativePath)}
                </span>
              </div>
              <div className="micro pl-3.5" style={{ color: token.colorErrorText }}>
                {item.reason}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="small"
                loading={retryingId === item.id}
                onClick={() => onRetryItem(item.id)}
              >
                重试
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SyncedDocsSection({ items }: { readonly items: readonly DemoSyncedDocItem[] }) {
  const { token } = theme.useToken();
  return (
    <section className="space-y-2">
      <Collapse
        size="small"
        defaultActiveKey={["synced-docs"]}
        items={[
          {
            key: "synced-docs",
            label: (
              <div className="flex items-center gap-2">
                <V314StatusDot tone="success" />
                <span className="font-medium" style={{ color: token.colorTextSecondary }}>
                  已同步文档
                </span>
              </div>
            ),
            children: (
              <div className="space-y-2">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-1"
                  >
                    <span className="min-w-0 font-medium" style={{ color: token.colorText }}>
                      {item.documentTitle}
                    </span>
                    <span
                      className="micro shrink-0 font-mono"
                      style={{ color: token.colorTextTertiary }}
                    >
                      {displayFileName(item.relativePath)}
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
