import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Tabs, theme } from "antd";
import {
  PendingReviewSection,
  SyncFailedSection,
  SyncSummaryBanner,
  SyncedDocsSection,
} from "./V314ResultSections";
import { V314MetricsStrip } from "./V314SharedBlocks";
import {
  DEMO_FAILED_ITEMS,
  DEMO_PENDING_DOCS,
  DEMO_SYNCED_DOC_ITEMS,
  DEMO_SYNC_SUMMARY,
} from "./v314-demo-data";

export interface V314SyncResultSceneProps {
  retriedId: string | null;
  retryingId: string | null;
  onRetryItem: (id: string) => void;
  onRetryFailed: () => void;
  onGoToReview: () => void;
}

export function V314SyncResultScene({
  retriedId,
  retryingId,
  onRetryItem,
  onRetryFailed,
  onGoToReview,
}: V314SyncResultSceneProps) {
  const { token } = theme.useToken();
  const failedItems = retriedId !== null ? [] : DEMO_FAILED_ITEMS;
  const retriedDoc = retriedId ? DEMO_PENDING_DOCS.find((doc) => doc.id === retriedId) : undefined;
  const syncedItems = retriedDoc
    ? [
        ...DEMO_SYNCED_DOC_ITEMS,
        {
          id: retriedDoc.id,
          documentTitle: retriedDoc.title,
          relativePath: retriedDoc.relativePath,
        },
      ]
    : DEMO_SYNCED_DOC_ITEMS;

  const retriedSuccess = retriedId !== null;

  const metrics = [
    { label: "已索引文档", value: 18 },
    { label: "待同步文档", value: failedItems.length, hasWarning: failedItems.length > 0 },
    { label: "尚未提取概念的文档", value: 2 },
  ];

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v314-sync-result-scene"
    >
      <div className="mx-auto w-full max-w-[960px] shrink-0 px-6 pt-3">
        <Tabs
          activeKey="inbox"
          tabBarStyle={{ marginBottom: 0 }}
          items={[
            { key: "inbox", label: "收件箱" },
            { key: "problems", label: "问题文件" },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[960px] px-6 py-6">
          <SemanticPageTitle title="文档库" />
          <V314MetricsStrip metrics={metrics} />

          <div className="mt-7 space-y-6 pb-10">
            <SyncSummaryBanner
              syncedDocsCount={
                retriedSuccess ? DEMO_SYNC_SUMMARY.totalDocs : DEMO_SYNC_SUMMARY.syncedDocs
              }
              failedCount={failedItems.length}
              retrying={retryingId !== null}
              onGoToReview={onGoToReview}
              onRetryFailed={onRetryFailed}
            />

            <PendingReviewSection onGoToReview={onGoToReview} />

            <SyncFailedSection
              failedItems={failedItems}
              retryingId={retryingId}
              onRetryItem={onRetryItem}
            />

            <SyncedDocsSection items={syncedItems} />
          </div>
        </div>
      </div>
    </div>
  );
}
