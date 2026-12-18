import { DocumentReadingLine } from "./DocumentReadingLine";
import type { ReadingLineKindInfo } from "./reading-line-kind";
import { renderLineTokens } from "./wikilink-pill";
import type { RenderConceptPillDeps } from "./wikilink-pill-primitives";
import type {
  DocumentConceptTokenInfo,
  MarkdownLineEntry,
  PlainTextMatcher,
} from "./wikilink-utils";

/**
 * 预览行批量渲染（v3.6.2 / M41 纯拆自组件体）：按行语法分类剥离 `#` / `>` 行首标记展示，
 * 列号偏移校正保持文档链接 / 双链药丸定位不变；代码行（frontmatter 原始行 / 围栏）保持原样。
 */
export function buildPreviewLines(
  entries: readonly MarkdownLineEntry[],
  lineClassInfos: readonly ReadingLineKindInfo[],
  ctx: {
    targetConceptMap?: Map<string, DocumentConceptTokenInfo>;
    plainTextMatcher: PlainTextMatcher | null;
    pillDeps: RenderConceptPillDeps;
    focusedLine?: number | null;
    showLineNumbers: boolean;
  },
) {
  return entries.map((entry, entryIndex) => {
    const classInfo = lineClassInfos[entryIndex];
    const displayText = classInfo?.displayText ?? entry.text;
    const columnOffset = classInfo?.markerWidth ?? 0;
    const tokenResult = entry.isCodeLine
      ? { nodes: [entry.text || "\u00A0"], matchedActiveColorIndex: null }
      : renderLineTokens(
          displayText,
          entry.lineNo,
          ctx.targetConceptMap,
          ctx.plainTextMatcher,
          ctx.pillDeps,
          columnOffset,
        );

    return (
      <DocumentReadingLine
        key={`line-${entry.lineNo}`}
        lineNo={entry.lineNo}
        isCodeLine={entry.isCodeLine}
        nodes={tokenResult.nodes}
        matchedActiveColorIndex={tokenResult.matchedActiveColorIndex}
        isFocusedLine={Boolean(ctx.focusedLine && entry.lineNo === ctx.focusedLine)}
        showLineNumbers={ctx.showLineNumbers}
        lineKind={entry.isCodeLine ? "text" : classInfo?.kind}
        quoteEdge={classInfo?.quoteEdge}
      />
    );
  });
}
