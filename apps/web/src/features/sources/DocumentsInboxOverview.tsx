import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DetailSectionLabel } from "@/features/glossary";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { getRecentDocIds } from "@/lib/recent-docs";
import { toast } from "@/lib/toast";
import type { DocumentListItem } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Spin, Typography, theme } from "antd";
import { InboxRecentDocCard } from "./InboxRecentDocCard";

export interface DocumentsInboxOverviewProps {
  /** 活跃 items（已剔除黑名单/已排除目录，随目录选中态过滤）。 */
  items: DocumentListItem[];
  total: number;
  isLoading: boolean;
  onSelectDocument: (documentId: string) => void;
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

  const metrics: Array<{
    label: string;
    value: number;
    tone?: "warning";
  }> = [
    { label: "已索引文档", value: total },
    {
      label: "待处理变动",
      value: drifted.length,
      tone: drifted.length > 0 ? "warning" : undefined,
    },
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
            borderTop: `1px solid ${token.colorBorderSecondary}`,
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
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                {metric.label}
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{
                  color: metric.tone === "warning" ? token.colorWarning : token.colorText,
                }}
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
            </div>

            {drifted.length > 0 ? (
              <div
                className="overflow-hidden rounded-[10px]"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              >
                {drifted.map((doc, index) => {
                  const actionPending =
                    acknowledgeMutation.isPending && acknowledgeMutation.variables === doc.id;
                  return (
                    <div
                      key={doc.id}
                      // biome-ignore lint/a11y/useSemanticElements: 行整面可点击且内嵌行动按钮
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectDocument(doc.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectDocument(doc.id);
                        }
                      }}
                      className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3"
                      style={{
                        borderTop:
                          index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                      }}
                      data-testid="inbox-row"
                      data-doc-path={doc.relative_path}
                      data-inbox-kind="drifted"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="truncate font-medium" style={{ color: token.colorText }}>
                            {displayFileName(doc.title)}
                          </div>
                        </div>
                        <div
                          className="micro flex flex-wrap items-center gap-x-3 gap-y-0.5"
                          style={{ color: token.colorTextTertiary }}
                        >
                          <span className="truncate font-mono">
                            {displayFileName(doc.relative_path)}
                          </span>
                          <span>原文有改动，待重新同步</span>
                        </div>
                      </div>
                      <Button
                        size="small"
                        loading={actionPending}
                        onClick={(event) => {
                          event.stopPropagation();
                          acknowledgeMutation.mutate(doc.id);
                        }}
                        data-testid={`inbox-action-drifted-${doc.id}`}
                      >
                        同步
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>

          {recentIds.length > 0 ? (
            <section className="space-y-2.5">
              <DetailSectionLabel label="最近阅读" />
              <div className="space-y-3">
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
