import {
  type DocumentAmbiguousWikilink,
  type DocumentResolvedLink,
  normalizeTerm,
} from "@cheeses/shared";
import { DocumentReadingLine } from "./DocumentReadingLine";
import { buildDocumentLinksByLine, openResolvedDocumentLink } from "./document-link-pill";
import type { ReadingLineKindInfo } from "./reading-line-kind";
import { renderLineTokens } from "./wikilink-pill";
import type { RenderConceptPillDeps } from "./wikilink-pill-primitives";
import type {
  DocumentConceptTokenInfo,
  MarkdownLineEntry,
  PlainTextMatcher,
} from "./wikilink-utils";

/**
 * 行内药丸依赖装配（v3.6.2 / M41 验收修订纯拆自组件体，仅搬不改行为）：
 * 按行归并歧义双链与文档链接列号索引，并挂接打开文档动作。
 */
export function buildPreviewPillDeps({
  ambiguousWikilinks,
  documentLinks,
  onOpenDocument,
  activeEntityKey,
  onSelectConcept,
  lineBindingByLine,
  onSelectAmbiguousWikilink,
}: {
  ambiguousWikilinks: readonly DocumentAmbiguousWikilink[];
  documentLinks?: DocumentResolvedLink[];
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  activeEntityKey?: string | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  lineBindingByLine?: Map<number, Map<string, DocumentConceptTokenInfo>>;
  onSelectAmbiguousWikilink?: (item: DocumentAmbiguousWikilink, element: HTMLElement) => void;
}): RenderConceptPillDeps {
  const ambiguousByLineTarget = new Map<string, DocumentAmbiguousWikilink>();
  for (const item of ambiguousWikilinks) {
    const norm = normalizeTerm(item.target);
    if (norm) {
      ambiguousByLineTarget.set(`${item.line}::${norm}`, item);
    }
  }

  return {
    activeEntityKey,
    onSelectConcept,
    lineBindingByLine,
    ambiguousByLineTarget,
    onSelectAmbiguousWikilink,
    documentLinksByLine: buildDocumentLinksByLine(documentLinks ?? []),
    onOpenDocumentLink: onOpenDocument
      ? (link: DocumentResolvedLink) => openResolvedDocumentLink(link, onOpenDocument)
      : undefined,
  };
}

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
