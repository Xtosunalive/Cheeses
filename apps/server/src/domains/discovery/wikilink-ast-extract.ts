import type { WikilinkOccurrence } from "@cheeses/shared";

const MAX_EXCERPT_CHARS = 300;
const WIKILINK_REGEX = /(!?)\[\[([^[\]\r\n|]+?)(?:\|([^[\]\r\n]+?))?\]\]/g;

const NON_CONCEPT_FILE_EXTENSIONS = new Set([
  ".md",
  ".base",
  ".canvas",
  ".excalidraw",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
  ".mp3",
  ".wav",
  ".m4a",
  ".mp4",
  ".mov",
  ".webm",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".csv",
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
]);

/**
 * 语法层纯判断：显式非概念双链目标（锚点/子路径 `#`、显式路径 `/` 或 `\`、显式非概念文件后缀如 `.md`/`.base`/`.canvas`/附件）
 * 直接归回引用/渲染层，永不进入概念发现候选；不误伤 `Node.js`、`Vue.js` 等真实技术概念。
 */
function isNonConceptWikilinkTarget(rawTarget: string): boolean {
  if (rawTarget.includes("#") || rawTarget.includes("/") || rawTarget.includes("\\")) {
    return true;
  }
  const dotIdx = rawTarget.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === rawTarget.length - 1) return false;
  return NON_CONCEPT_FILE_EXTENSIONS.has(rawTarget.slice(dotIdx).toLowerCase());
}

interface MdastPoint {
  readonly line: number;
  readonly column: number;
  readonly offset?: number;
}

interface MdastPosition {
  readonly start: MdastPoint;
  readonly end: MdastPoint;
}

interface MdastNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly MdastNode[];
  readonly position?: MdastPosition;
}

interface MarkdownAstParser {
  parse(markdown: string): unknown;
}

function buildLineStartOffsets(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineColumn(
  lineStarts: readonly number[],
  offset: number,
): { line: number; column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid]!;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIndex = Math.max(0, hi);
  const lineStart = lineStarts[lineIndex] ?? 0;
  return {
    line: lineIndex + 1,
    column: offset - lineStart + 1,
  };
}

function formatExcerpt(lineText: string): string {
  const trimmed = lineText.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_EXCERPT_CHARS) {
    return trimmed;
  }
  return `${chars.slice(0, MAX_EXCERPT_CHARS - 1).join("")}…`;
}

function computeFallbackLocation(
  textValue: string,
  matchIndex: number,
  pos?: MdastPosition,
): { line: number; column: number } {
  const baseLine = pos?.start.line ?? 1;
  const baseCol = pos?.start.column ?? 1;
  const prefix = textValue.slice(0, matchIndex);
  const lastNewline = prefix.lastIndexOf("\n");
  if (lastNewline === -1) {
    return { line: baseLine, column: baseCol + matchIndex };
  }
  const newlineCount = (prefix.match(/\n/g) ?? []).length;
  return {
    line: baseLine + newlineCount,
    column: matchIndex - lastNewline,
  };
}

export function extractWikilinksFromMarkdown(
  parser: MarkdownAstParser,
  markdown: string,
): WikilinkOccurrence[] {
  if (!markdown || !markdown.includes("[[")) {
    return [];
  }

  const root = parser.parse(markdown) as unknown as MdastNode;
  const rawLines = markdown.split(/\r?\n/);
  const lineStarts = buildLineStartOffsets(markdown);
  const occurrences: WikilinkOccurrence[] = [];

  const visitNode = (node: MdastNode): void => {
    // Strictly ignore fenced/indented code blocks and inline code spans
    if (node.type === "code" || node.type === "inlineCode") {
      return;
    }

    if (node.type === "text" && typeof node.value === "string" && node.value.includes("[[")) {
      const textValue = node.value;
      const pos = node.position;
      const nodeStartOffset = pos?.start.offset;
      const nodeEndOffset = pos?.end.offset;
      const rawSlice =
        nodeStartOffset !== undefined && nodeEndOffset !== undefined
          ? markdown.slice(nodeStartOffset, nodeEndOffset)
          : undefined;
      let rawSearchCursor = 0;

      WIKILINK_REGEX.lastIndex = 0;
      let match = WIKILINK_REGEX.exec(textValue);
      while (match !== null) {
        const rawMatch = match[0];
        const isEmbed = match[1] === "!";
        const rawTarget = match[2]?.trim() ?? "";
        const rawAlias = match[3]?.trim();

        let startOffset: number | undefined;
        let endOffset: number | undefined;
        let line: number | undefined;
        let column: number | undefined;

        if (rawSlice !== undefined && nodeStartOffset !== undefined) {
          const foundIdx = rawSlice.indexOf(rawMatch, rawSearchCursor);
          if (foundIdx !== -1) {
            startOffset = nodeStartOffset + foundIdx;
            endOffset = startOffset + rawMatch.length;
            rawSearchCursor = foundIdx + rawMatch.length;
            const loc = offsetToLineColumn(lineStarts, startOffset);
            line = loc.line;
            column = loc.column;
          }
        }

        if (!isEmbed && rawTarget.length > 0 && !isNonConceptWikilinkTarget(rawTarget)) {
          if (line === undefined) {
            const fallback = computeFallbackLocation(textValue, match.index, pos);
            line = fallback.line;
            column = fallback.column;
          }

          const lineText = rawLines[line - 1] ?? textValue;
          occurrences.push({
            raw: rawMatch,
            target: rawTarget,
            ...(rawAlias && rawAlias.length > 0 ? { alias: rawAlias } : {}),
            line,
            ...(column !== undefined ? { column } : {}),
            ...(startOffset !== undefined ? { start_offset: startOffset } : {}),
            ...(endOffset !== undefined ? { end_offset: endOffset } : {}),
            excerpt: formatExcerpt(lineText),
          });
        }

        match = WIKILINK_REGEX.exec(textValue);
      }
      return;
    }

    if (node.children) {
      for (const child of node.children) {
        visitNode(child);
      }
    }
  };

  visitNode(root);
  return occurrences;
}
