import { FreshnessDot } from "@/features/glossary";
import { Button, Typography, theme } from "antd";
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
  const hideTopExcerpt = !isResolved && Boolean(ev.updatedExcerpt);

  return (
    <div className="space-y-2">
      <div
        className="flex flex-wrap items-start justify-between gap-2 py-1 pl-3"
        style={{
          borderLeft: `2px solid ${isResolved ? token.colorPrimaryBorder : token.colorWarning}`,
        }}
      >
        <div
          className={
            isResolved
              ? "flex min-w-0 basis-full flex-col items-start gap-1 xl:basis-auto xl:flex-1 xl:flex-row xl:gap-2.5"
              : "contents"
          }
        >
          <span
            className="shrink-0 font-mono tabular-nums"
            style={{ color: token.colorTextTertiary }}
          >
            {!isResolved
              ? `初始位置：第 ${ev.lineNo} 行`
              : ev.previousLineNo
                ? `第 ${ev.lineNo} 行（初始位置：第 ${ev.previousLineNo} 行）`
                : `第 ${ev.lineNo} 行`}
          </span>
          {isResolved ? (
            <span className="min-w-0 flex-1 break-words" style={{ color: token.colorText }}>
              {ev.updatedExcerpt ?? ev.excerpt}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!isResolved && ev.duplicate ? (
            <>
              <FreshnessDot freshness="source_changed" />
              <span className="micro" style={{ color: token.colorTextSecondary }}>
                原文重复，请核对位置
              </span>
            </>
          ) : null}
          {!isResolved && !ev.duplicate ? (
            <FreshnessDot freshness="source_changed" showLabel={!ev.duplicate} />
          ) : null}
        </div>
        {!isResolved && !hideTopExcerpt ? (
          <span className="order-last basis-full break-words" style={{ color: token.colorText }}>
            {ev.excerpt}
          </span>
        ) : null}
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
