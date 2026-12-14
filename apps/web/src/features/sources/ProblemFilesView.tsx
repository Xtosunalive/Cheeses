import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { Button, Typography, theme } from "antd";
import { MOCK_PROBLEM_FILES } from "./mock-problem-files";

export interface ProblemFilesViewProps {
  onOpenDocumentLine: (documentId: string, lineNo?: number) => void;
}

export function ProblemFilesView({ onOpenDocumentLine }: ProblemFilesViewProps) {
  const { token } = theme.useToken();
  const items = MOCK_PROBLEM_FILES;

  const ingestFailedCount = items.filter((item) => item.kind === "ingest_failed").length;
  const piiCount = items.filter((item) => item.kind === "pii_flagged").length;
  const mismatchCount = items.filter((item) => item.kind === "link_mismatch").length;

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
    {
      label: "引用失效",
      value: mismatchCount,
      tone: mismatchCount > 0 ? "warning" : undefined,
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

          <div
            className="overflow-hidden rounded-[10px]"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            {items.map((item, index) => {
              const dotColor =
                item.kind === "ingest_failed" ? token.colorError : token.colorWarning;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                  style={{
                    borderTop: index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                  }}
                  data-testid={`problem-file-row-${item.id}`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      <Typography.Text strong style={{ color: token.colorText }}>
                        {item.documentTitle}
                      </Typography.Text>
                      <span
                        className="micro rounded px-1.5 py-0.5"
                        style={{
                          background: token.colorFillQuaternary,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {item.kindLabel}
                      </span>
                      <span
                        className="micro rounded px-1.5 py-0.5"
                        style={{
                          background: token.colorFillQuaternary,
                          color: token.colorTextTertiary,
                        }}
                      >
                        {item.externalStatus}
                      </span>
                    </div>

                    <div
                      className="micro flex flex-wrap items-center gap-x-3 gap-y-0.5"
                      style={{ color: token.colorTextTertiary }}
                    >
                      <span className="font-mono">{item.relativePath}</span>
                      <span style={{ color: token.colorTextSecondary }}>{item.reason}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      size="small"
                      type="text"
                      onClick={() => onOpenDocumentLine(item.documentId, item.lineNo)}
                      data-testid={`problem-file-jump-${item.id}`}
                    >
                      {item.passageLabel}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
