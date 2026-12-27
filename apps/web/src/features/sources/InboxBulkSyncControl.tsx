import { useQuery } from "@tanstack/react-query";
import { Button, Popconfirm, theme } from "antd";
import { useState } from "react";
import {
  SyncFailedList,
  SyncProgressBanner,
  SyncStatusDot,
  SyncedDocsSection,
} from "./InboxBulkSyncResultSections";
import { useInboxBulkSync } from "./useInboxBulkSync";

export interface InboxBulkSyncControlProps {
  /** 当前概念库中真实待核对的引用数（改写 / 重复 / 删除），同步不会清除，仅作结果对照。 */
  pendingReviewCount: number;
  onGoToReview: () => void;
}

/**
 * 收件箱「全部同步」（v3.14 UI-R5-02～05）：打开确认时才查当前库完整可见待同步清单
 * （`drifted_only=true` 不带目录），确认框给出精确篇数；确认后逐篇同步显示进度、可取消，
 * 失败逐篇列出并支持「重试失败项」只重试失败篇；切库 / 换账号后停止续发并清掉旧结果。
 */
export function InboxBulkSyncControl({
  pendingReviewCount,
  onGoToReview,
}: InboxBulkSyncControlProps) {
  const { token } = theme.useToken();
  const { snapshot, runAll, retryFailures, cancel, reset, driftedListQuery } = useInboxBulkSync();
  const driftedList = useQuery({ ...driftedListQuery, enabled: false });
  const [confirmOpen, setConfirmOpen] = useState(false);

  const isRunning = snapshot.phase === "running";
  const result = snapshot.result;
  const driftedListItems = driftedList.data?.items ?? [];
  const driftedCount = driftedList.data?.drifted_count ?? driftedListItems.length;
  const canConfirm = driftedList.isSuccess && !driftedList.isLoading && driftedListItems.length > 0;

  const openConfirm = (open: boolean) => {
    if (open) void driftedList.refetch();
    setConfirmOpen(open);
  };

  return (
    <div className="space-y-3" data-testid="inbox-bulk-sync">
      <Popconfirm
        open={confirmOpen}
        placement="topRight"
        title="确认全部同步"
        description={`将同步当前知识库中全部 ${driftedCount} 篇待同步文档。待核对的原文引用不会被修改。`}
        okText="确认同步"
        cancelText="取消"
        icon={null}
        okButtonProps={{ disabled: !canConfirm, loading: driftedList.isFetching }}
        onConfirm={() => {
          setConfirmOpen(false);
          if (!canConfirm) return;
          void runAll(driftedListItems);
        }}
        onCancel={() => setConfirmOpen(false)}
        onOpenChange={openConfirm}
      >
        <Button
          type="primary"
          size="small"
          loading={isRunning}
          disabled={isRunning}
          onClick={() => openConfirm(true)}
          data-testid="btn-sync-all"
        >
          全部同步
        </Button>
      </Popconfirm>

      {driftedList.isError ? (
        <div
          className="micro inline-flex items-center gap-1"
          style={{ color: token.colorErrorText }}
          data-testid="inbox-sync-list-error"
        >
          待同步清单加载失败
          <Button
            type="link"
            size="small"
            onClick={() => void driftedList.refetch()}
            data-testid="inbox-sync-list-retry"
          >
            重试
          </Button>
        </div>
      ) : null}

      {driftedList.isSuccess && driftedListItems.length === 0 && !isRunning && !result ? (
        <div
          className="micro"
          style={{ color: token.colorTextTertiary }}
          data-testid="inbox-sync-empty"
        >
          当前知识库没有待同步文档
        </div>
      ) : null}

      {isRunning ? (
        <SyncProgressBanner done={snapshot.done} total={snapshot.total} onCancel={cancel} />
      ) : null}

      {result && !isRunning ? (
        <>
          <section
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid="inbox-sync-result"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <SyncStatusDot tone="success" />
                <span
                  className="tabular-nums"
                  style={{ color: token.colorText }}
                  data-testid="inbox-sync-synced-count"
                >
                  {`已同步 ${result.synced.length} 篇`}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <SyncStatusDot tone="warning" />
                <span
                  className="tabular-nums"
                  style={{ color: token.colorTextSecondary }}
                  data-testid="inbox-sync-pending-review-count"
                >
                  {`${pendingReviewCount} 条引用待核对`}
                </span>
              </span>
              {result.failed.length > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <SyncStatusDot tone="error" />
                  <span
                    className="tabular-nums"
                    style={{ color: token.colorErrorText }}
                    data-testid="inbox-sync-failed-count"
                  >
                    {`${result.failed.length} 篇失败`}
                  </span>
                </span>
              ) : null}
              {result.cancelled ? (
                <span className="micro" style={{ color: token.colorTextTertiary }}>
                  已取消
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="small"
                type="primary"
                onClick={onGoToReview}
                data-testid="btn-go-review"
              >
                去处理
              </Button>
              {result.failed.length > 0 ? (
                <Button
                  size="small"
                  onClick={() => void retryFailures(result.failed.map((item) => item.document))}
                  data-testid="btn-retry-failed"
                >
                  重试失败项
                </Button>
              ) : null}
              <Button size="small" type="text" onClick={reset} data-testid="btn-sync-dismiss">
                关闭
              </Button>
            </div>
          </section>

          <SyncFailedList
            failures={result.failed}
            busy={isRunning}
            onRetry={(document) => void retryFailures([document])}
          />
          <SyncedDocsSection synced={result.synced} />
        </>
      ) : null}
    </div>
  );
}
