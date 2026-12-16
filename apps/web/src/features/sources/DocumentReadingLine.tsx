import { getConceptPaletteVars } from "@/lib/concept-palette";
import { theme } from "antd";
import type { ReactNode } from "react";

export interface DocumentReadingLineProps {
  lineNo: number;
  isCodeLine: boolean;
  nodes: ReactNode[];
  matchedActiveColorIndex: number | null;
  isFocusedLine: boolean;
  showLineNumbers: boolean;
}

/**
 * 文档阅读单行渲染组件（M37 Step 0 纯拆自 `WikilinkMarkdownPreview.tsx`）：
 * 仅负责单行布局、行号列、高亮底色/左竖条与代码行样式，不持有业务状态。
 */
export function DocumentReadingLine({
  lineNo,
  isCodeLine,
  nodes,
  matchedActiveColorIndex,
  isFocusedLine,
  showLineNumbers,
}: DocumentReadingLineProps) {
  const { token } = theme.useToken();
  const hasActiveConcept = matchedActiveColorIndex !== null;
  const isHighlighted = hasActiveConcept || isFocusedLine;
  const activePalette = getConceptPaletteVars(matchedActiveColorIndex ?? 0);

  return (
    <div
      data-line-no={lineNo}
      data-code-line={isCodeLine ? "true" : undefined}
      data-highlighted={isHighlighted ? "true" : undefined}
      className={
        showLineNumbers
          ? "grid grid-cols-[40px_1fr] gap-3 px-3 py-1 transition-colors duration-200"
          : "px-4 py-1 transition-colors duration-200"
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
    </div>
  );
}
