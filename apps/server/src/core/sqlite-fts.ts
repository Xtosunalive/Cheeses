/**
 * FTS5 text plumbing for the derived index (contract 06 §五).
 *
 * The contract locks the FTS5 tokenizer to `unicode61`, which does NOT segment CJK:
 * a whole Chinese sentence becomes ONE token, so substring queries like 「词元」 can
 * never match 「切分词元」. Instead of swapping the tokenizer (forbidden by contract),
 * we segment CJK character runs into per-character space-separated tokens at FTS WRITE
 * time, apply the same segmentation on the QUERY side, and append a `*` prefix-match
 * marker to the last token. Latin/digit words are kept whole (unicode61 already splits
 * and case-folds them). Snippets and locators are NEVER taken from FTS content columns
 * (they store segmented text); they are always recomputed by scanning the ORIGINAL text.
 */

import { normalizeTerm } from "@cheeses/shared";
import { exactPassageTokens } from "./passage-tokens.js";

const CJK_CHAR_RE =
  /[\u1100-\u11FF\u2E80-\uA4CF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFD}]/u;
const WORD_TOKEN_RE = /^[A-Za-z0-9_]+$/;

function isCjkChar(ch: string): boolean {
  return CJK_CHAR_RE.test(ch);
}

/**
 * Segments text for an FTS content column: every CJK character is separated by a
 * space (per-character token), while contiguous latin/digit/underscore words stay intact.
 */
export function segmentTextForFts(raw: string): string {
  if (!raw) {
    return "";
  }
  const out: string[] = [];
  let currentWord = "";
  const flushWord = () => {
    if (currentWord.length > 0) {
      out.push(currentWord);
      currentWord = "";
    }
  };
  for (const ch of raw) {
    if (isCjkChar(ch)) {
      flushWord();
      out.push(ch);
    } else if (/\s/.test(ch)) {
      flushWord();
    } else {
      currentWord += ch;
    }
  }
  flushWord();
  return out.join(" ");
}

/**
 * Query-side twin of `segmentTextForFts`: returns lowercased tokens where every CJK
 * character becomes its own token and latin/digit words stay whole.
 */
export function tokenizeQuery(raw: string): string[] {
  const out: string[] = [];
  for (const word of raw.split(/\s+/)) {
    if (word.length === 0) {
      continue;
    }
    if (WORD_TOKEN_RE.test(word)) {
      out.push(word.toLowerCase());
      continue;
    }
    let currentWord = "";
    const flushWord = () => {
      if (currentWord.length > 0) {
        out.push(currentWord.toLowerCase());
        currentWord = "";
      }
    };
    for (const ch of word) {
      if (isCjkChar(ch)) {
        flushWord();
        out.push(ch.toLowerCase());
      } else if (/[A-Za-z0-9_]/.test(ch)) {
        currentWord += ch;
      } else {
        flushWord();
      }
    }
    flushWord();
  }
  return out;
}

/**
 * Builds a safe FTS5 MATCH expression: tokens are double-quoted bareword-proof
 * phrases combined by implicit AND; the LAST token gets the `*` prefix marker so
 * 「词元」 still matches 「词元化」 style extensions.
 */
export function buildFtsMatchExpression(rawQuery: string): string {
  const tokens = tokenizeQuery(rawQuery)
    .map((token) => token.replace(/"/g, ""))
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return "";
  }
  const last = tokens.length - 1;
  return tokens.map((token, i) => (i === last ? `"${token}"*` : `"${token}"`)).join(" ");
}

/**
 * 文档检索 FTS5 表达式构造（F3 / AC-R21-01）：
 * 含精确编号/版本（如 `P18`、`1.12.5`）时取消末词元 `*` 通配，防止混入 `P180` / `1.12.50`；
 * 普通词查询完整保留 `buildFtsMatchExpression` 的前缀召回语义。
 */
export function buildDocumentFtsMatchExpression(rawQuery: string): string {
  const exactTokens = exactPassageTokens(normalizeTerm(rawQuery));
  if (exactTokens.length === 0) {
    return buildFtsMatchExpression(rawQuery);
  }
  const tokens = tokenizeQuery(rawQuery)
    .map((token) => token.replace(/"/g, ""))
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return "";
  }
  return tokens.map((token) => `"${token}"`).join(" ");
}

/**
 * 校验文本是否按完整词边界命中查询中的所有精确编号/版本（无精确编号时恒为 true）。
 * 对路径做 `.md` 尾缀剥离，避免 `P18.md` 的 `.m` 触发点分数字前瞻误拒。
 */
export function matchesExactQueryTokens(text: string, rawQuery: string): boolean {
  const exactTokens = exactPassageTokens(normalizeTerm(rawQuery));
  if (exactTokens.length === 0) {
    return true;
  }
  const present = new Set(exactPassageTokens(normalizeTerm(text)));
  return exactTokens.every((token) => present.has(token));
}

export function buildDocumentExactHaystack(
  title: string,
  relativePath: string,
  contentMarkdown?: string,
): string {
  const pathWithoutExt = relativePath.replace(/\.md$/i, "");
  return `${title} ${pathWithoutExt} ${contentMarkdown ?? ""}`;
}

export interface OriginalTextHit {
  /** 1-based absolute line number in the original file. */
  readonly line: number;
  /** Trimmed excerpt of the hit line (may contain ellipsis when clipped). */
  readonly snippet: string;
  /** Full trimmed original line text without ellipsis clipping (for verifiable evidence adoption). */
  readonly lineText: string;
}

const MAX_SNIPPET_CHARS = 160;

function clipSnippet(lineText: string, hitIndex: number, needleLength: number): string {
  const trimmed = lineText.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_SNIPPET_CHARS) {
    return trimmed;
  }
  // hitIndex/needleLength are computed on the case-folded line; clamp to the trimmed bounds.
  const safeHit = Math.min(Math.max(0, hitIndex), chars.length - 1);
  const safeLen = Math.max(1, Math.min(needleLength, chars.length - safeHit));
  const start = Math.max(0, safeHit - 24);
  const end = Math.min(chars.length, safeHit + safeLen + 48);
  const body = chars.slice(start, end).join("");
  return `${start > 0 ? "…" : ""}${body}${end < chars.length ? "…" : ""}`;
}

function frontmatterBodyLineIndex(originalText: string): number {
  const lines = originalText.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") return i + 1;
  }
  return 0;
}

interface LineScore {
  readonly text: string;
  readonly score: 0 | 1 | 2;
  readonly hitIndex: number;
  readonly needleLength: number;
}

function scoreLine(
  lineText: string,
  fullQuery: string,
  tokens: readonly string[],
  hasExactTokens: boolean,
  rawQuery: string,
): LineScore {
  const trimmed = lineText.trim();
  if (hasExactTokens && !matchesExactQueryTokens(trimmed, rawQuery)) {
    return { text: trimmed, score: 0, hitIndex: 0, needleLength: 0 };
  }
  const lowered = trimmed.toLowerCase();
  const directIdx = lowered.indexOf(fullQuery);
  if (directIdx !== -1) {
    return { text: trimmed, score: 2, hitIndex: directIdx, needleLength: fullQuery.length };
  }
  const offsets = tokens.map((token) => lowered.indexOf(token));
  if (tokens.length > 0 && offsets.every((idx) => idx !== -1)) {
    const first = Math.min(...offsets.filter((idx) => idx >= 0));
    return { text: trimmed, score: 2, hitIndex: first, needleLength: fullQuery.length };
  }
  const anyIdx = offsets.find((idx) => idx !== -1);
  if (anyIdx !== undefined && anyIdx !== -1) {
    const hitToken = tokens[offsets.indexOf(anyIdx)] ?? fullQuery;
    return { text: trimmed, score: 1, hitIndex: anyIdx, needleLength: hitToken.length };
  }
  return { text: trimmed, score: 0, hitIndex: 0, needleLength: 0 };
}

/**
 * Locates the first hit of the query in the ORIGINAL text by line scan and returns the
 * absolute 1-based locator line plus an original-text snippet (never FTS segmented text).
 * Pass 1 prefers lines containing the whole query or ALL tokens; pass 2 falls back to
 * the first line containing ANY token (prefix `*` hits like 75190 for "7519*").
 * Returns undefined when the original text has no trace of the query (defensive).
 */
export function locateInOriginalText(
  originalText: string,
  rawQuery: string,
  tokens: readonly string[],
): OriginalTextHit | undefined {
  const fullQuery = rawQuery.trim().toLowerCase();
  const hasExactTokens = exactPassageTokens(normalizeTerm(rawQuery)).length > 0;
  const lines = originalText.split(/\r?\n/);
  const firstBodyIndex = frontmatterBodyLineIndex(originalText);
  let fallback: OriginalTextHit | undefined;

  for (let i = firstBodyIndex; i < lines.length; i++) {
    const scored = scoreLine(lines[i] ?? "", fullQuery, tokens, hasExactTokens, rawQuery);
    if (scored.score >= 2) {
      return {
        line: i + 1,
        snippet: clipSnippet(scored.text, scored.hitIndex, scored.needleLength),
        lineText: scored.text,
      };
    }
    if (scored.score === 1 && fallback === undefined) {
      fallback = {
        line: i + 1,
        snippet: clipSnippet(scored.text, scored.hitIndex, scored.needleLength),
        lineText: scored.text,
      };
    }
  }
  return fallback;
}
