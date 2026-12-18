import { getConceptPaletteVars } from "@/lib/concept-palette";
import { Typography, theme } from "antd";
import type { ReactNode } from "react";
import type { ReadingLineKind } from "./reading-line-kind";

export interface DocumentReadingLineProps {
  lineNo: number;
  isCodeLine: boolean;
  nodes: ReactNode[];
  matchedActiveColorIndex: number | null;
  isFocusedLine: boolean;
  showLineNumbers: boolean;
  /** v3.6.2 / M41：行首语法分类（`#` 标题 / `>` 引文），缺省 text 零行为变化。 */
  lineKind?: ReadingLineKind;
  /** 连续引文组内位置：同组行共享一张浅底引用卡的圆角边缘。 */
  quoteEdge?: "start" | "middle" | "end" | "single" | null;
}

const QUOTE_EDGE_CLASS: Record<NonNullable<DocumentReadingLineProps["quoteEdge"]>, string> = {
  start: "rounded-t-[6px] pt-2",
  middle: "",
  end: "rounded-b-[6px] pb-2",
  single: "rounded-[6px] py-2",
};

/**
 * 文档阅读单行渲染组件（M37 Step 0 纯拆自 `WikilinkMarkdownPreview.tsx`）：
 * 仅负责单行布局、行号列、高亮底色/左竖条与代码行样式，不持有业务状态。
 * v3.6.2 / M41 增补：标题行走原生 Typography 字阶（h1→level2 / h2→level4 / 其余→加粗
 * 正文），引文行按连续组渲染为浅底引用卡；分类词法与内容过滤无关，正文零删改。
 */
export function DocumentReadingLine({
  lineNo,
  isCodeLine,
  nodes,
  matchedActiveColorIndex,
  isFocusedLine,
  showLineNumbers,
  lineKind = "text",
  quoteEdge = null,
}: DocumentReadingLineProps) {
  const { token } = theme.useToken();
  const hasActiveConcept = matchedActiveColorIndex !== null;
  const isHighlighted = hasActiveConcept || isFocusedLine;
  const activePalette = getConceptPaletteVars(matchedActiveColorIndex ?? 0);
  const isQuote = lineKind === "quote";
  const isHeading = lineKind === "heading1" || lineKind === "heading2" || lineKind === "heading3";

  return (
    <div
      data-line-no={lineNo}
      data-code-line={isCodeLine ? "true" : undefined}
      data-highlighted={isHighlighted ? "true" : undefined}
      className={
        showLineNumbers
          ? `grid grid-cols-[40px_1fr] gap-3 px-3 transition-colors duration-200 ${isQuote ? "py-0" : "py-1"}`
          : `px-4 transition-colors duration-200 ${isQuote ? "py-0" : "py-1"}`
      }
      style={
        isHighlighted
          ? {
              backgroundColor: hasActiveConcept ? activePalette.line : token.colorWarningBg,
              boxShadow: `inset 3px 0 0 ${
                hasActiveConcept ? activePalette.dot : token.colorWarning
              }`,
            }
          : undefined
      }
    >
      {showLineNumbers ? (
        <span
          className="select-none text-right tabular-nums"
          style={{
            color: hasActiveConcept
              ? activePalette.text
              : isFocusedLine
                ? token.colorWarning
                : token.colorTextTertiary,
            fontWeight: isHighlighted ? 600 : 400,
          }}
        >
          {lineNo}
        </span>
      ) : null}
      {isQuote ? (
        <div
          className={`min-w-0 px-3 ${QUOTE_EDGE_CLASS[quoteEdge ?? "single"]}`}
          style={{ background: token.colorFillQuaternary }}
          data-quote-line="true"
        >
          <span
            className="whitespace-pre-wrap break-words"
            style={{ color: token.colorTextSecondary }}
          >
            {nodes}
          </span>
        </div>
      ) : isHeading ? (
        lineKind === "heading1" ? (
          <Typography.Title
            level={2}
            className="mt-5 mb-2 whitespace-pre-wrap break-words"
            style={{ color: token.colorTextHeading }}
          >
            {nodes}
          </Typography.Title>
        ) : lineKind === "heading2" ? (
          <Typography.Title
            level={4}
            className="mt-4 mb-1.5 whitespace-pre-wrap break-words"
            style={{ color: token.colorTextHeading }}
          >
            {nodes}
          </Typography.Title>
        ) : (
          <p
            className="mt-3 mb-1 whitespace-pre-wrap break-words font-medium"
            style={{ color: token.colorTextHeading }}
          >
            {nodes}
          </p>
        )
      ) : (
        <span
          className={
            isCodeLine
              ? "whitespace-pre-wrap break-words font-mono"
              : "whitespace-pre-wrap break-words"
          }
          style={{ color: isCodeLine ? token.colorTextTertiary : token.colorText }}
        >
          {nodes}
        </span>
      )}
    </div>
  );
}
