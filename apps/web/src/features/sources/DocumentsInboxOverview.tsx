import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DetailSectionLabel } from "@/features/glossary";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { getRecentDocIds } from "@/lib/recent-docs";
import { toast } from "@/lib/toast";
import type { DocumentListItem } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Spin, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { InboxBulkSyncControl } from "./InboxBulkSyncControl";
import { InboxRecentDocCard } from "./InboxRecentDocCard";

export interface DocumentsInboxOverviewProps {
  /** 活跃 items（已剔除黑名单/已排除目录，随目录选中态过滤）。 */
  items: DocumentListItem[];
  total: number;
  isLoading: boolean;
  onSelectDocument: (documentId: string) => void;
  /** v3.14 UI-R5-03：当前库真实待核对引用数（改写 / 重复 / 删除），全部同步不会清除。 */
  pendingReviewCount?: number;
  onGoToReview?: () => void;
}

function DriftedDocumentsTable({
  drifted,
  pendingId,
  onSelectDocument,
  onAcknowledge,
}: {
  drifted: readonly DocumentListItem[];
  pendingId?: string;
  onSelectDocument: (documentId: string) => void;
  onAcknowledge: (documentId: string) => void;
}) {
  const { token } = theme.useToken();

  const columns: ColumnsType<DocumentListItem> = [
    {
      title: "文档",
      key: "document",
      ellipsis: true,
      render: (_, doc) => (
        <div className="min-w-0 space-y-0.5">
          <div
            className="truncate font-medium"
            style={{ color: token.colorText }}
            title={displayFileName(doc.title)}
          >
            {displayFileName(doc.title)}
          </div>
          <div
            className="micro truncate font-mono"
            style={{ color: token.colorTextTertiary }}
            title={displayFileName(doc.relative_path)}
          >
            {displayFileName(doc.relative_path)}
          </div>
        </div>
      ),
    },
    {
      title: "状态",
      key: "status",
      width: 176,
      render: () => (
        <span
          className="micro inline-flex items-center gap-1.5 whitespace-nowrap"
          style={{ color: token.colorTextSecondary }}
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: token.colorWarning }}
          />
          原文有改动，待重新同步
        </span>
      ),
    },
    {
      title: "操作",
      key: "action",
      align: "right",
      width: 84,
      render: (_, doc) => (
        <Button
          size="small"
          loading={pendingId === doc.id}
          onClick={(event) => {
            event.stopPropagation();
            onAcknowledge(doc.id);
          }}
          data-testid={`inbox-action-drifted-${doc.id}`}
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
      <Table<DocumentListItem>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={[...drifted]}
        pagination={false}
        tableLayout="fixed"
        onRow={(doc) => ({
          onClick: () => onSelectDocument(doc.id),
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelectDocument(doc.id);
            }
          },
          tabIndex: 0,
          className: "cursor-pointer",
          "data-testid": "inbox-row",
          "data-doc-path": doc.relative_path,
          "data-inbox-kind": "drifted",
        })}
      />
    </div>
  );
}

/**
 * 文档库总览态「收件箱」（v3.8 W1 退役 AI 发现入口，仅保留待同步队列）：
 * - 三指标条（已索引 / 待处理变动 / 未提炼概念文档）；
 * - 队列为空时该区留空，只保留区头。
 */
export function DocumentsInboxOverview({
  items,
  total,
  isLoading,
  onSelectDocument,
  pendingReviewCount = 0,
  onGoToReview,
}: DocumentsInboxOverviewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

  const drifted = items.filter((doc) => doc.status === "drifted");
  const unextracted = items.filter((doc) => doc.concepts_count === 0 && doc.status !== "drifted");
  const recentIds = getRecentDocIds();

  const acknowledgeMutation = useMutation({
    mutationFn: (documentId: string) => apiClient.acknowledgeDocument(documentId),
    onSuccess: async () => {
      toast.success("已核对原文改动，基线已更新");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "同步失败，请重试。");
    },
  });

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="documents-inbox">
        <Spin />
      </div>
    );
  }

  const metrics: Array<{ label: string; value: number; hasWarning?: boolean }> = [
    { label: "已索引文档", value: total },
    { label: "待处理变动", value: drifted.length, hasWarning: drifted.length > 0 },
    { label: "未提炼概念文档", value: unextracted.length },
  ];

  return (
    <div
      className="h-full overflow-y-auto"
      style={{ background: token.colorBgContainer }}
      data-testid="documents-inbox"
    >
      <div className="mx-auto w-full max-w-[960px] px-6 py-6">
        <SemanticPageTitle title="文档库" />

        <div
          className="grid grid-cols-3 py-4"
          style={{
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {metrics.map((metric, index) => (
            <div
              key={metric.label}
              className={index > 0 ? "pl-5" : undefined}
              style={
                index > 0 ? { borderLeft: `1px solid ${token.colorBorderSecondary}` } : undefined
              }
            >
              <div
                className="micro flex items-center gap-1.5"
                style={{ color: token.colorTextTertiary }}
              >
                {metric.hasWarning ? (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: token.colorWarning }}
                  />
                ) : null}
                <span>{metric.label}</span>
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{ color: token.colorText }}
              >
                {metric.value}
              </Typography.Title>
            </div>
          ))}
        </div>

        <div className="mt-8 space-y-10 pb-10">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <DetailSectionLabel
                label="待处理队列"
                meta={drifted.length > 0 ? String(drifted.length) : undefined}
              />
              <InboxBulkSyncControl
                pendingReviewCount={pendingReviewCount}
                onGoToReview={() => onGoToReview?.()}
              />
            </div>

            {drifted.length > 0 ? (
              <DriftedDocumentsTable
                drifted={drifted}
                pendingId={
                  acknowledgeMutation.isPending ? acknowledgeMutation.variables : undefined
                }
                onSelectDocument={onSelectDocument}
                onAcknowledge={(id) => acknowledgeMutation.mutate(id)}
              />
            ) : null}
          </section>

          {recentIds.length > 0 ? (
            <section className="space-y-2.5">
              <DetailSectionLabel label="最近阅读" />
              <div className="space-y-2.5">
                {recentIds.map((id) => (
                  <InboxRecentDocCard
                    key={id}
                    documentId={id}
                    items={items}
                    onSelectDocument={onSelectDocument}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
