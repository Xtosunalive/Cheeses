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
export function buildLineEntries(rawLines: readonly string[]): MarkdownLineEntry[] {
  let activeFence: string | null = null;
  return rawLines.map((text, idx) => {
    const lineNo = idx + 1;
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

export interface PlainTextMatcher {
  regex: RegExp;
  byNorm: Map<string, PlainTextConceptTarget>;
}

/** Build the longest-term-first matcher for evidence-linked plain-text concepts. */
export function buildPlainTextMatcher(
  plainTextConcepts: readonly PlainTextConceptTarget[] | undefined,
): PlainTextMatcher | null {
  if (!plainTextConcepts || plainTextConcepts.length === 0) return null;
  const termPairs: Array<{ term: string; norm: string; info: PlainTextConceptTarget }> = [];
  const seenTerm = new Set<string>();
  for (const item of plainTextConcepts) {
    for (const rawTerm of item.terms) {
      const trimmed = rawTerm.trim();
      const norm = normalizeTerm(trimmed);
      if (!trimmed || !norm || seenTerm.has(norm)) continue;
      seenTerm.add(norm);
      termPairs.push({ term: trimmed, norm, info: item });
    }
  }
  if (termPairs.length === 0) return null;
  termPairs.sort((a, b) => b.term.length - a.term.length);
  const pattern = termPairs.map((p) => escapeRegExp(p.term)).join("|");
  const byNorm = new Map(termPairs.map((p) => [p.norm, p.info]));
  return {
    regex: new RegExp(`(${pattern})`, "gi"),
    byNorm,
  };
}
