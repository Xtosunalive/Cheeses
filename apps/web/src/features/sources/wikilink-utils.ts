import { normalizeTerm } from "@cheeses/shared";

export const WIKILINK_REGEX = /\[\[([^[\]\r\n]+?)\]\]/g;

export interface DocumentConceptTokenInfo {
  entityKey: string;
  name: string;
  colorIndex: number;
  kind: "certified" | "pending";
}

export interface PlainTextConceptTarget extends DocumentConceptTokenInfo {
  terms: string[];
  evidenceLines?: number[];
}

export interface TextSelectionCreatePayload {
  text: string;
  lineNo: number;
  excerpt: string;
  existingConflictName?: string;
}

export function extractWikilinkTarget(rawInner: string): string {
  const withoutAlias = rawInner.split("|")[0] ?? rawInner;
  const withoutHeading = withoutAlias.split("#")[0] ?? withoutAlias;
  return withoutHeading.trim();
}

export function normalizeSelectedTerm(raw: string): string {
  const trimmed = raw.trim();
  const fullWikilink = /^\[\[([^[\]\r\n]+?)\]\]$/.exec(trimmed);
  if (fullWikilink?.[1]) {
    return extractWikilinkTarget(fullWikilink[1]);
  }
  return trimmed.replace(/^\[+/, "").replace(/\]+$/, "").trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findEnclosingElement(node: Node | null, selector: string): HTMLElement | null {
  let current: Node | null = node;
  while (current) {
    if (current instanceof HTMLElement && current.matches(selector)) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

export interface MarkdownLineEntry {
  lineNo: number;
  text: string;
  isCodeLine: boolean;
}

/** Split raw markdown into lines while flagging fenced code-block lines. */
function buildLineEntries(rawLines: readonly string[], startLineNo = 1): MarkdownLineEntry[] {
  let activeFence: string | null = null;
  return rawLines.map((text, idx) => {
    const lineNo = startLineNo + idx;
    const trimmed = text.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    const marker = fenceMatch?.[1];
    let isCodeLine = activeFence !== null;

    if (marker) {
      const fenceChar = marker.charAt(0);
      if (!activeFence) {
        activeFence = fenceChar;
        isCodeLine = true;
      } else if (fenceChar === activeFence) {
        activeFence = null;
        isCodeLine = true;
      }
    }

    return { lineNo, text, isCodeLine };
  });
}

/**
 * 构建文档预览行列表：
 * - 当存在合法 Frontmatter 且默认折叠时，隐藏顶部 `1..bodyStartLineOffset` 行，正文从 `L{bodyStartLineOffset + 1}` 起算；
 * - 当展开原始属性行时，前 `1..bodyStartLineOffset` 行以只读代码行形式呈现，正文仍从 `L{bodyStartLineOffset + 1}` 起算。
 */
export function buildPreviewLineEntries(
  rawLines: readonly string[],
  bodyStartLineOffset: number,
  showRawFrontmatter: boolean,
): MarkdownLineEntry[] {
  if (bodyStartLineOffset <= 0) {
    return buildLineEntries(rawLines, 1);
  }
  const frontmatterEntries: MarkdownLineEntry[] = showRawFrontmatter
    ? rawLines.slice(0, bodyStartLineOffset).map((text, idx) => ({
        lineNo: idx + 1,
        text,
        isCodeLine: true,
      }))
    : [];
  const bodyEntries = buildLineEntries(
    rawLines.slice(bodyStartLineOffset),
    bodyStartLineOffset + 1,
  );
  return [...frontmatterEntries, ...bodyEntries];
}

export interface PlainTextMatcher {
  regex: RegExp;
  /** Multiple homonymous concepts may share a normalized term on different lines (M6). */
  byNorm: Map<string, PlainTextConceptTarget[]>;
}

/** Build the longest-term-first matcher for evidence-linked plain-text concepts. */
export function buildPlainTextMatcher(
  plainTextConcepts: readonly PlainTextConceptTarget[] | undefined,
): PlainTextMatcher | null {
  if (!plainTextConcepts || plainTextConcepts.length === 0) return null;
  const uniqueTerms: string[] = [];
  const seenPatternNorm = new Set<string>();
  const byNorm = new Map<string, PlainTextConceptTarget[]>();

  for (const item of plainTextConcepts) {
    for (const rawTerm of item.terms) {
      const trimmed = rawTerm.trim();
      const norm = normalizeTerm(trimmed);
      if (!trimmed || !norm) continue;
      if (!seenPatternNorm.has(norm)) {
        seenPatternNorm.add(norm);
        uniqueTerms.push(trimmed);
      }
      let list = byNorm.get(norm);
      if (!list) {
        list = [];
        byNorm.set(norm, list);
      }
      if (!list.some((existing) => existing.entityKey === item.entityKey)) {
        list.push(item);
      }
    }
  }
  if (uniqueTerms.length === 0) return null;
  uniqueTerms.sort((a, b) => b.length - a.length);
  const pattern = uniqueTerms.map((t) => escapeRegExp(t)).join("|");
  return {
    regex: new RegExp(`(${pattern})`, "gi"),
    byNorm,
  };
}
