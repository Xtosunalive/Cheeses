import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { displayFileName } from "@/lib/file-name";
import { Button, Empty, Popconfirm, Progress, Table, Tabs, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useState } from "react";
import { V314MetricsStrip, V314StatusDot } from "./V314SharedBlocks";
import { DEMO_PENDING_DOCS, type DemoPendingDoc } from "./v314-demo-data";

export interface V314InboxSyncSceneProps {
  onSyncCompleted: () => void;
}

function PendingDocsTable({
  docs,
  isSyncing,
  syncingRowId,
  onSyncRow,
}: {
  readonly docs: readonly DemoPendingDoc[];
  readonly isSyncing: boolean;
  readonly syncingRowId: string | null;
  readonly onSyncRow: (docId: string) => void;
}) {
  const { token } = theme.useToken();

  const columns: ColumnsType<DemoPendingDoc> = [
    {
      title: "文档",
      key: "document",
      ellipsis: true,
      render: (_, doc) => (
        <div className="min-w-0 space-y-0.5">
          <div className="truncate font-medium" style={{ color: token.colorText }}>
            {displayFileName(doc.title)}
          </div>
          <div className="micro truncate font-mono" style={{ color: token.colorTextTertiary }}>
            {displayFileName(doc.relativePath)}
          </div>
        </div>
      ),
    },
    {
      title: "状态",
      key: "status",
      width: 196,
      render: () => (
        <span
          className="micro inline-flex items-center gap-1.5 whitespace-nowrap"
          style={{ color: token.colorTextSecondary }}
        >
          <V314StatusDot tone="warning" />
          来源已变更
        </span>
      ),
    },
    {
      title: "操作",
      key: "action",
      align: "right",
      width: 88,
      render: (_, doc) => (
        <Button
          size="small"
          disabled={isSyncing}
          loading={syncingRowId === doc.id}
          onClick={() => onSyncRow(doc.id)}
        >
          同步
        </Button>
      ),
    },
  ];

  return (
    <div
      className="overflow-hidden rounded-[10px]"
      style={{ border: `1px solid ${token.colorBorderSecondary}` }}
    >
      <Table<DemoPendingDoc>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={[...docs]}
        pagination={false}
        tableLayout="fixed"
      />
    </div>
  );
}

function SyncProgressBanner({
  syncedCount,
  total,
}: { readonly syncedCount: number; readonly total: number }) {
  const { token } = theme.useToken();
  const percent = total > 0 ? Math.round((syncedCount / total) * 100) : 0;
  return (
    <div
      className="flex items-center justify-between gap-4 rounded-[8px] px-3.5 py-2.5"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="sync-progress-bar"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          className="micro shrink-0 font-medium tabular-nums"
          style={{ color: token.colorText }}
        >
          {`正在同步 ${syncedCount} / ${total}`}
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
    </div>
  );
}

export function V314InboxSyncScene({ onSyncCompleted }: V314InboxSyncSceneProps) {
  const { token } = theme.useToken();
  const [overviewTab, setOverviewTab] = useState<"inbox" | "problems">("inbox");
  const [confirmOpen, setConfirmOpen] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncingRowId, setSyncingRowId] = useState<string | null>(null);
  const [syncedCount, setSyncedCount] = useState(0);

  const pendingDocs = DEMO_PENDING_DOCS;

  useEffect(() => {
    if (!isSyncing) return;
    const timers: number[] = [];
    for (let step = 1; step <= pendingDocs.length; step += 1) {
      timers.push(
        window.setTimeout(() => {
          setSyncedCount(step);
          if (step === pendingDocs.length) onSyncCompleted();
        }, step * 700),
      );
    }
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [isSyncing, onSyncCompleted, pendingDocs.length]);

  const metrics = [
    { label: "已索引文档", value: 18 },
    { label: "待同步文档", value: pendingDocs.length, hasWarning: pendingDocs.length > 0 },
    { label: "尚未提取概念的文档", value: 2 },
  ];

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v314-inbox-sync-scene"
    >
      <div className="mx-auto flex w-full max-w-[960px] shrink-0 items-center justify-between gap-3 px-6 pt-3">
        <Tabs
          activeKey={overviewTab}
          onChange={(key) => setOverviewTab(key === "problems" ? "problems" : "inbox")}
          tabBarStyle={{ marginBottom: 0 }}
          items={[
            { key: "inbox", label: "收件箱" },
            { key: "problems", label: "问题文件" },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {overviewTab === "problems" ? (
          <div className="mx-auto w-full max-w-[960px] px-6 py-10">
            <Empty description="当前知识库暂无问题文件" />
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[960px] px-6 py-6">
            <SemanticPageTitle title="文档库" />
            <V314MetricsStrip metrics={metrics} />

            <div className="mt-8 space-y-3 pb-10">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <DetailSectionLabel label="待同步文档" meta={pendingDocs.length} />
                </div>

                <Popconfirm
                  open={confirmOpen}
                  placement="topRight"
                  title="确认全部同步"
                  description={`将同步当前知识库中全部 ${pendingDocs.length} 篇待同步文档。待核对的原文引用不会被修改。`}
                  okText="确认同步"
                  cancelText="取消"
                  icon={null}
                  overlayStyle={{ maxWidth: 320 }}
                  onConfirm={() => {
                    setConfirmOpen(false);
                    setIsSyncing(true);
                  }}
                  onCancel={() => setConfirmOpen(false)}
                >
                  <Button
                    type="primary"
                    size="small"
                    loading={isSyncing}
                    disabled={isSyncing}
                    onClick={() => setConfirmOpen(true)}
                    data-testid="btn-sync-all"
                  >
                    全部同步
                  </Button>
                </Popconfirm>
              </div>

              {isSyncing ? (
                <SyncProgressBanner syncedCount={syncedCount} total={pendingDocs.length} />
              ) : null}

              {isSyncing ? null : (
                <PendingDocsTable
                  docs={pendingDocs}
                  isSyncing={isSyncing}
                  syncingRowId={syncingRowId}
                  onSyncRow={setSyncingRowId}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
