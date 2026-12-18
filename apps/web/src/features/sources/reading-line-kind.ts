/**
 * 阅读态行语法分类（v3.6.2 / M41 阅读排版层级）：
 * 仅按 Markdown 行首语法（`#` 标题、`>` 引文）做纯词法分类并计算展示文本剥离的
 * 标记宽度，不识别章节名称、不过滤任何用户内容；列表 / 代码 / frontmatter 行
 * 一律保持原样（isCodeLine 由 buildPreviewLineEntries 判定，分类只对非代码行生效）。
 */
export type ReadingLineKind = "heading1" | "heading2" | "heading3" | "quote" | "text";

export interface ReadingLineClass {
  kind: ReadingLineKind;
  /** 展示文本（剥掉行首 `#`/`>` 标记与紧随的空格；其余字符原样保留）。 */
  displayText: string;
  /** 被剥离的行首标记宽度，用于文档链接列号偏移校正（column + markerWidth）。 */
  markerWidth: number;
}

const HEADING_MATCH = /^#{1,6}[ \t]+/;

/** 纯函数：按行首语法分类阅读行；空行与普通文本返回 text 且零剥离。 */
export function classifyReadingLine(rawText: string): ReadingLineClass {
  const headingMatch = HEADING_MATCH.exec(rawText);
  if (headingMatch) {
    const markerWidth = headingMatch[0].length;
    const level = headingMatch[0].trimEnd().length;
    return {
      kind: level === 1 ? "heading1" : level === 2 ? "heading2" : "heading3",
      displayText: rawText.slice(markerWidth),
      markerWidth,
    };
  }
  const quoteMatch = /^>[ \t]?/.exec(rawText);
  if (quoteMatch) {
    const markerWidth = quoteMatch[0].length;
    return {
      kind: "quote",
      displayText: rawText.slice(markerWidth),
      markerWidth,
    };
  }
  return { kind: "text", displayText: rawText, markerWidth: 0 };
}

export interface ReadingLineKindInfo extends ReadingLineClass {
  /** 连续引文行组内的位置（仅 quote 有值）：用于把连续 `>` 行渲染为一张连续引用卡。 */
  quoteEdge: "start" | "middle" | "end" | "single" | null;
}

/** 纯函数：为整篇预览行批量定类（含展示文本与标记宽度），并计算连续引文组的边缘位置。 */
export function classifyReadingLines(
  rawTexts: readonly string[],
  isCodeLineByIndex: (index: number) => boolean,
): ReadingLineKindInfo[] {
  const kinds = rawTexts.map((text, index) =>
    isCodeLineByIndex(index)
      ? { kind: "text" as const, displayText: text, markerWidth: 0 }
      : classifyReadingLine(text),
  );
  return kinds.map((current, index) => {
    if (current.kind !== "quote") {
      return { ...current, quoteEdge: null };
    }
    const prev = kinds[index - 1];
    const next = kinds[index + 1];
    const prevIsQuote = prev?.kind === "quote";
    const nextIsQuote = next?.kind === "quote";
    if (prevIsQuote && nextIsQuote) return { ...current, quoteEdge: "middle" };
    if (prevIsQuote) return { ...current, quoteEdge: "end" };
    if (nextIsQuote) return { ...current, quoteEdge: "start" };
    return { ...current, quoteEdge: "single" };
  });
}
