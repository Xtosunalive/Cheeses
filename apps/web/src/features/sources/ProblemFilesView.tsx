import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import type { ProblemFileItem } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Spin, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { HTMLAttributes } from "react";
import {
  EXTERNAL_STATUS_LABELS,
  ISSUE_KIND_LABELS,
  formatProblemReason,
  getPrimaryIssueLine,
} from "./problem-files-helpers";

export interface ProblemFilesViewProps {
  onOpenDocumentLine: (documentId: string, lineNo?: number) => void;
}

function ProblemFileCell({
  item,
  onOpenDocumentLine,
}: {
  item: ProblemFileItem;
  onOpenDocumentLine: (documentId: string, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  const isIngestError = item.issues.includes("ingest_failure");
  const dotColor = isIngestError ? token.colorError : token.colorWarning;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
        <Typography.Text
          strong
          className="min-w-0 truncate"
          style={{ color: token.colorText }}
          title={item.title || item.relative_path}
        >
          {item.title || item.relative_path}
        </Typography.Text>
      </div>
      <div
        className="micro flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5"
        style={{ color: token.colorTextTertiary }}
      >
        <span className="min-w-0 max-w-full truncate font-mono" title={item.relative_path}>
          {item.relative_path}
        </span>
        <span className="shrink-0" style={{ color: token.colorTextSecondary }}>
          {formatProblemReason(item)}
        </span>
      </div>
      {item.readable && item.pii_hits.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {item.pii_hits.map((hit, hitIdx) => (
            <Button
              key={`${hit.line}-${hitIdx}`}
              size="small"
              title={hit.preview}
              className="tabular-nums"
              onClick={() => onOpenDocumentLine(item.document_id, hit.line)}
              data-testid={`problem-file-pii-line-${item.document_id}-${hit.line}`}
            >
              第 {hit.line} 行
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ProblemFilesTable({
  items,
  onOpenDocumentLine,
}: {
  items: readonly ProblemFileItem[];
  onOpenDocumentLine: (documentId: string, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();

  const columns: ColumnsType<ProblemFileItem> = [
    {
      title: "文件",
      key: "file",
      ellipsis: true,
      render: (_, item) => <ProblemFileCell item={item} onOpenDocumentLine={onOpenDocumentLine} />,
    },
    {
      title: "问题",
      key: "issues",
      width: 140,
      render: (_, item) => (
        <div className="flex flex-wrap items-center gap-1">
          {item.issues.map((issue) => (
            <span
              key={issue}
              className="micro whitespace-nowrap rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {ISSUE_KIND_LABELS[issue]}
            </span>
          ))}
        </div>
      ),
    },
    {
      title: "对外状态",
      key: "exposure",
      width: 160,
      render: (_, item) => {
        const externalText =
          item.exposed_domains.length > 0
            ? `${EXTERNAL_STATUS_LABELS[item.external_exposure_status]}（${item.exposed_domains.join("、")}）`
            : EXTERNAL_STATUS_LABELS[item.external_exposure_status];
        return (
          <span className="micro" style={{ color: token.colorTextTertiary }}>
            {externalText}
          </span>
        );
      },
    },
    {
      title: "操作",
      key: "action",
      align: "right",
      width: 132,
      render: (_, item) => {
        const primaryLine = getPrimaryIssueLine(item);
        if (item.target_action === "backup_restore") {
          return (
            <Button
              size="small"
              type="text"
              onClick={() => {
                window.location.hash = "#/settings/backup";
              }}
              data-testid={`problem-file-jump-${item.document_id}`}
            >
              前往备份与恢复
            </Button>
          );
        }
        if (!item.readable) return null;
        return (
          <Button
            size="small"
            type="text"
            className="tabular-nums"
            onClick={() => onOpenDocumentLine(item.document_id, primaryLine)}
            data-testid={`problem-file-jump-${item.document_id}`}
          >
            {primaryLine ? `定位第 ${primaryLine} 行` : "打开文档"}
          </Button>
        );
      },
    },
  ];

  return (
    <div
      className="overflow-hidden rounded-[10px]"
      style={{ border: `1px solid ${token.colorBorderSecondary}` }}
    >
      <Table<ProblemFileItem>
        size="small"
        rowKey="document_id"
        columns={columns}
        dataSource={[...items]}
        tableLayout="fixed"
        pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
        onRow={(item) =>
          ({
            "data-testid": `problem-file-row-${item.document_id}`,
          }) as HTMLAttributes<HTMLTableRowElement>
        }
      />
    </div>
  );
}

export function ProblemFilesView({ onOpenDocumentLine }: ProblemFilesViewProps) {
  const { token } = theme.useToken();
  const query = useQuery({
    queryKey: queryKeys.problemFiles,
    queryFn: () => passagesApiClient.listProblemFiles(),
  });

  if (query.isLoading) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="problem-files-view">
        <Spin />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="p-6" data-testid="problem-files-view">
        <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const items = query.data?.items ?? [];
  const ingestFailedCount = items.filter((item) => item.issues.includes("ingest_failure")).length;
  const piiCount = items.filter((item) => item.issues.includes("pii")).length;

  const metrics: Array<{ label: string; value: number; tone?: "warning" | "error" }> = [
    {
      label: "索引失败",
      value: ingestFailedCount,
      tone: ingestFailedCount > 0 ? "error" : undefined,
    },
    { label: "敏感信息", value: piiCount, tone: piiCount > 0 ? "warning" : undefined },
  ];

  return (
    <div
      className="h-full overflow-y-auto"
      style={{ background: token.colorBgContainer }}
      data-testid="problem-files-view"
    >
      <div className="mx-auto w-full max-w-[960px] px-6 py-6">
        <div
          className="grid grid-cols-2 py-4"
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
              <div
                className="micro flex items-center gap-1.5"
                style={{ color: token.colorTextTertiary }}
              >
                {metric.tone ? (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        metric.tone === "error" ? token.colorError : token.colorWarning,
                    }}
                  />
                ) : null}
                <span>{metric.label}</span>
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{
                  color: metric.tone === "error" ? token.colorErrorText : token.colorText,
                }}
              >
                {metric.value}
              </Typography.Title>
            </div>
          ))}
        </div>

        <section className="mt-8 space-y-2.5 pb-10">
          <DetailSectionLabel label="问题文件" meta={items.length} />

          {items.length === 0 ? (
            <div className="py-10">
              <Empty description="当前知识库暂无问题文件" />
            </div>
          ) : (
            <ProblemFilesTable items={items} onOpenDocumentLine={onOpenDocumentLine} />
          )}
        </section>
      </div>
    </div>
  );
}
