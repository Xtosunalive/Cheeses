import { FreshnessDot } from "@/features/glossary";
import { Button, Typography, theme } from "antd";
import { V314StatusDot } from "./V314SharedBlocks";
import type { DemoConceptEvidenceItem } from "./v314-demo-data";

export function ConceptEvidenceDiffRow({
  ev,
  isResolved,
  onSync,
}: {
  readonly ev: DemoConceptEvidenceItem;
  readonly isResolved: boolean;
  readonly onSync: (id: string) => void;
}) {
  const { token } = theme.useToken();
  const displayExcerpt = isResolved && ev.updatedExcerpt ? ev.updatedExcerpt : ev.excerpt;

  return (
    <div className="space-y-2">
      <div
        className="flex flex-wrap items-start justify-between gap-2 py-1 pl-3"
        style={{
          borderLeft: `2px solid ${isResolved ? token.colorPrimaryBorder : token.colorWarning}`,
        }}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            className="shrink-0 font-mono tabular-nums"
            style={{ color: token.colorTextTertiary }}
          >
            {`第 ${ev.lineNo} 行`}
          </span>
          <span className="min-w-0 flex-1 break-words" style={{ color: token.colorText }}>
            {displayExcerpt}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {ev.previousLineNo ? (
            <span
              className="micro font-mono tabular-nums"
              style={{ color: token.colorTextTertiary }}
            >
              {`原第 ${ev.previousLineNo} 行`}
            </span>
          ) : null}
          {isResolved ? (
            <span className="micro inline-flex items-center gap-1.5">
              <V314StatusDot tone="success" />
              <span style={{ color: token.colorTextSecondary }}>已同步</span>
            </span>
          ) : (
            <FreshnessDot freshness="source_changed" showLabel />
          )}
        </div>
      </div>

      {!isResolved && ev.updatedExcerpt ? (
        <div
          className="space-y-2.5 rounded-[6px] p-3"
          style={{
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button size="small" type="primary" onClick={() => onSync(ev.id)}>
              更新引用
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <div
              className="space-y-1 rounded-[6px] p-2.5"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Typography.Text type="secondary" className="micro block">
                原引用内容
              </Typography.Text>
              <Typography.Text
                className="block whitespace-pre-wrap"
                style={{ color: token.colorTextSecondary }}
              >
                {ev.excerpt}
              </Typography.Text>
            </div>
            <div
              className="space-y-1 rounded-[6px] p-2.5"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Typography.Text type="secondary" className="micro block">
                当前原文
              </Typography.Text>
              <Typography.Text
                className="block whitespace-pre-wrap"
                style={{ color: token.colorText }}
              >
                {ev.updatedExcerpt}
              </Typography.Text>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
