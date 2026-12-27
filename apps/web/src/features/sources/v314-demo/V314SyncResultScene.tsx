import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Tabs, theme } from "antd";
import { useState } from "react";
import {
  AutoFixedDetailsSection,
  PendingReviewSection,
  SyncFailedSection,
  SyncSummaryBanner,
} from "./V314ResultSections";
import { V314MetricsStrip } from "./V314SharedBlocks";
import { DEMO_FAILED_ITEMS, DEMO_SYNC_SUMMARY } from "./v314-demo-data";

export interface V314SyncResultSceneProps {
  onGoToReview: () => void;
}

export function V314SyncResultScene({ onGoToReview }: V314SyncResultSceneProps) {
  const { token } = theme.useToken();
  const [retriedSuccess, setRetriedSuccess] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [refreshed, setRefreshed] = useState(false);

  const syncedDocsCount = retriedSuccess
    ? DEMO_SYNC_SUMMARY.totalDocs
    : DEMO_SYNC_SUMMARY.syncedDocs;
  const failedItems = retriedSuccess ? [] : DEMO_FAILED_ITEMS;

  const metrics = [
    { label: "已索引文档", value: 18 },
    { label: "待处理变动", value: failedItems.length, hasWarning: failedItems.length > 0 },
    { label: "未提取概念文档", value: 2 },
  ];

  const handleRetryFailed = () => {
    setRetrying(true);
    window.setTimeout(() => {
      setRetrying(false);
      setRetriedSuccess(true);
    }, 180);
  };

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
              syncedDocsCount={syncedDocsCount}
              failedCount={failedItems.length}
              retrying={retrying}
              onGoToReview={onGoToReview}
              onRetryFailed={handleRetryFailed}
              onReset={() => setRetriedSuccess(false)}
            />

            <PendingReviewSection onGoToReview={onGoToReview} />

            <SyncFailedSection
              failedItems={failedItems}
              refreshed={refreshed}
              retrying={retrying}
              onRefresh={() => setRefreshed(true)}
              onRetryFailed={handleRetryFailed}
            />

            <AutoFixedDetailsSection />
          </div>
        </div>
      </div>
    </div>
  );
}
