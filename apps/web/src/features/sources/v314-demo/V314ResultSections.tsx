import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { displayFileName } from "@/lib/file-name";
import { Button, Collapse, theme } from "antd";
import { V314StatusDot } from "./V314SharedBlocks";
import {
  DEMO_AUTO_FIXED_ITEMS,
  DEMO_PENDING_REVIEW_ITEMS,
  DEMO_SYNC_SUMMARY,
  type DemoFailedDocItem,
} from "./v314-demo-data";

export function SyncSummaryBanner({
  syncedDocsCount,
  failedCount,
  retrying,
  onGoToReview,
  onRetryFailed,
  onReset,
}: {
  readonly syncedDocsCount: number;
  readonly failedCount: number;
  readonly retrying: boolean;
  readonly onGoToReview: () => void;
  readonly onRetryFailed: () => void;
  readonly onReset: () => void;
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
            {`已同步 ${syncedDocsCount} 篇 · 自动修正 ${DEMO_SYNC_SUMMARY.autoFixedRefs} 个概念引用`}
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
          去核对
        </Button>
        {failedCount > 0 ? (
          <Button size="small" loading={retrying} onClick={onRetryFailed}>
            重试失败项
          </Button>
        ) : (
          <Button size="small" onClick={onReset}>
            重置
          </Button>
        )}
      </div>
    </section>
  );
}

export function PendingReviewSection({ onGoToReview }: { readonly onGoToReview: () => void }) {
  const { token } = theme.useToken();
  return (
    <section className="space-y-2.5" data-testid="pending-review-section">
      <DetailSectionLabel label="待核对引用" meta={DEMO_PENDING_REVIEW_ITEMS.length} />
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
                  {`${item.documentTitle} · 第 ${item.lineNo} 行`}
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
              去核对
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SyncFailedSection({
  failedItems,
  refreshed,
  retrying,
  onRefresh,
  onRetryFailed,
}: {
  readonly failedItems: readonly DemoFailedDocItem[];
  readonly refreshed: boolean;
  readonly retrying: boolean;
  readonly onRefresh: () => void;
  readonly onRetryFailed: () => void;
}) {
  const { token } = theme.useToken();
  if (failedItems.length === 0) return null;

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
                {refreshed ? "已刷新至最新状态" : item.reason}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button size="small" onClick={onRefresh}>
                刷新
              </Button>
              <Button size="small" loading={retrying} onClick={onRetryFailed}>
                重试
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AutoFixedDetailsSection() {
  const { token } = theme.useToken();
  return (
    <section className="space-y-2">
      <Collapse
        size="small"
        defaultActiveKey={["auto-fixed"]}
        items={[
          {
            key: "auto-fixed",
            label: (
              <div className="flex items-center gap-2">
                <V314StatusDot tone="success" />
                <span className="font-medium" style={{ color: token.colorTextSecondary }}>
                  已自动修正明细
                </span>
                <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                  {DEMO_AUTO_FIXED_ITEMS.length}
                </span>
              </div>
            ),
            children: (
              <div className="space-y-2">
                {DEMO_AUTO_FIXED_ITEMS.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-1"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-medium" style={{ color: token.colorText }}>
                        {item.documentTitle}
                      </span>
                      <span className="micro ml-2" style={{ color: token.colorTextSecondary }}>
                        {item.detail}
                      </span>
                    </div>
                    <span
                      className="micro shrink-0 tabular-nums"
                      style={{ color: token.colorTextTertiary }}
                    >
                      {`${item.updatedCount} 处`}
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
