import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Spin, Typography, theme } from "antd";
import {
  EXTERNAL_STATUS_LABELS,
  ISSUE_KIND_LABELS,
  formatProblemReason,
  getPrimaryIssueLine,
} from "./problem-files-helpers";

export interface ProblemFilesViewProps {
  onOpenDocumentLine: (documentId: string, lineNo?: number) => void;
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

  const metrics: Array<{
    label: string;
    value: number;
    tone?: "warning" | "error";
  }> = [
    {
      label: "索引失败",
      value: ingestFailedCount,
      tone: ingestFailedCount > 0 ? "error" : undefined,
    },
    {
      label: "敏感信息",
      value: piiCount,
      tone: piiCount > 0 ? "warning" : undefined,
    },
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
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                {metric.label}
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{
                  color:
                    metric.tone === "warning"
                      ? token.colorWarning
                      : metric.tone === "error"
                        ? token.colorErrorText
                        : token.colorText,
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
            <div
              className="overflow-hidden rounded-[10px]"
              style={{ border: `1px solid ${token.colorBorderSecondary}` }}
            >
              {items.map((item, index) => {
                const isIngestError = item.issues.includes("ingest_failure");
                const dotColor = isIngestError ? token.colorError : token.colorWarning;
                const primaryLine = getPrimaryIssueLine(item);
                const externalText =
                  item.exposed_domains.length > 0
                    ? `${EXTERNAL_STATUS_LABELS[item.external_exposure_status]}（${item.exposed_domains.join("、")}）`
                    : EXTERNAL_STATUS_LABELS[item.external_exposure_status];
                return (
                  <div
                    key={item.document_id}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                    style={{
                      borderTop: index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                    }}
                    data-testid={`problem-file-row-${item.document_id}`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: dotColor }}
                        />
                        <Typography.Text strong style={{ color: token.colorText }}>
                          {item.title || item.relative_path}
                        </Typography.Text>
                        {item.issues.map((issue) => (
                          <span
                            key={issue}
                            className="micro rounded px-1.5 py-0.5"
                            style={{
                              background: token.colorFillQuaternary,
                              color: token.colorTextSecondary,
                            }}
                          >
                            {ISSUE_KIND_LABELS[issue]}
                          </span>
                        ))}
                        <span
                          className="micro rounded px-1.5 py-0.5"
                          style={{
                            background: token.colorFillQuaternary,
                            color: token.colorTextTertiary,
                          }}
                        >
                          {externalText}
                        </span>
                      </div>

                      <div
                        className="micro flex flex-wrap items-center gap-x-3 gap-y-0.5"
                        style={{ color: token.colorTextTertiary }}
                      >
                        <span className="font-mono">{item.relative_path}</span>
                        <span style={{ color: token.colorTextSecondary }}>
                          {formatProblemReason(item)}
                        </span>
                      </div>
                      {item.readable && item.pii_hits.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {item.pii_hits.map((hit, hitIdx) => (
                            <Button
                              key={`${hit.line}-${hitIdx}`}
                              size="small"
                              title={hit.preview}
                              onClick={() => onOpenDocumentLine(item.document_id, hit.line)}
                              data-testid={`problem-file-pii-line-${item.document_id}-${hit.line}`}
                            >
                              第 {hit.line} 行
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {item.target_action === "backup_restore" ? (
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
                      ) : item.readable ? (
                        <Button
                          size="small"
                          type="text"
                          onClick={() => onOpenDocumentLine(item.document_id, primaryLine)}
                          data-testid={`problem-file-jump-${item.document_id}`}
                        >
                          {primaryLine ? `定位第 ${primaryLine} 行` : "打开文档"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
