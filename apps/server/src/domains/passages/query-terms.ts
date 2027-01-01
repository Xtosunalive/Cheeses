import { normalizeTerm } from "@cheeses/shared";
import { exactPassageTokens } from "../../core/passage-tokens.js";
import {
  buildFtsMatchExpression,
  segmentTextForFts,
  tokenizeQuery,
} from "../../core/sqlite-fts.js";

/**
 * 原段取材查询词解析、精确编号/版本识别与 FTS 表达式构造（含 #336 英文停用词与宽松 OR 回退）。
 */
const TUTORIAL_QUERY_RE = /(教程|入门|指南|怎么用|步骤|tutorial|guide)/i;
const CJK_SEQ_RE = /[\u4e00-\u9fff]{2,}/g;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;
const LATIN_WORD_RE = /^[a-z0-9_]+$/;

/**
 * 确定性英文功能词/疑问词与缩写尾缀停用词表（#336）：
 * 仅在无精确编号/版本（`exactTokens.length === 0`）时作用于非精确查询；
 * 若整句全是停用词则自动回退保留原词，避免查询变空。
 */
const EN_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "done",
  "have",
  "has",
  "had",
  "can",
  "could",
  "will",
  "would",
  "shall",
  "should",
  "may",
  "might",
  "must",
  "what",
  "when",
  "where",
  "who",
  "whom",
  "whose",
  "which",
  "why",
  "how",
  "in",
  "on",
  "at",
  "to",
  "from",
  "of",
  "for",
  "with",
  "about",
  "by",
  "into",
  "onto",
  "over",
  "under",
  "after",
  "before",
  "between",
  "during",
  "through",
  "and",
  "or",
  "but",
  "nor",
  "so",
  "yet",
  "if",
  "then",
  "than",
  "as",
  "that",
  "this",
  "these",
  "those",
  "it",
  "its",
  "i",
  "me",
  "my",
  "we",
  "us",
  "our",
  "you",
  "your",
  "he",
  "him",
  "his",
  "she",
  "her",
  "they",
  "them",
  "their",
  "there",
  "here",
  "not",
  "no",
  "up",
  "out",
  "off",
  "down",
  "very",
  "just",
  "also",
  "too",
  "more",
  "most",
  "some",
  "any",
  "all",
  "much",
  "many",
  "own",
  "same",
  "other",
  "such",
  "only",
  "still",
  "s",
  "t",
  "d",
  "m",
  "ll",
  "re",
  "ve",
  "doesn",
  "didn",
  "isn",
  "aren",
  "wasn",
  "weren",
  "hasn",
  "haven",
  "hadn",
  "wouldn",
  "couldn",
  "shouldn",
  "mustn",
]);

export interface ParsedPassageQuery {
  readonly rawTerms: readonly string[];
  /** 去除标点与英文停用词后的实词项，供 `same_passage` 判定使用。 */
  readonly matchTerms: readonly string[];
  readonly exactTokens: readonly string[];
  readonly strictExpr: string;
  readonly bigrams: readonly string[];
  /** 去停用词后的拉丁实词（长度 ≥ 2，精确编号查询为空），与中文 `bigrams` 对称参与宽松 OR 与覆盖率过滤。 */
  readonly latinTerms: readonly string[];
  readonly relaxedExpr: string;
  readonly isTutorialQuery: boolean;
}

export function extractCjkBigrams(text: string): string[] {
  const bigrams = new Set<string>();
  for (const match of text.matchAll(CJK_SEQ_RE)) {
    const seq = match[0];
    for (let i = 0; i < seq.length - 1; i++) {
      bigrams.add(seq.slice(i, i + 2));
    }
  }
  return [...bigrams];
}

function isEnglishStopword(token: string): boolean {
  return LATIN_WORD_RE.test(token) && EN_STOPWORDS.has(token);
}

function isShortLatinToken(token: string): boolean {
  if (!LATIN_WORD_RE.test(token)) return false;
  if (!token.includes("_")) return token.length < 3;
  const parts = token.split("_").filter((part) => part.length > 0);
  const lastPart = parts[parts.length - 1];
  return !lastPart || lastPart.length < 3;
}

function buildFtsFromTokens(tokens: readonly string[]): string {
  const safe = tokens.map((token) => token.replace(/"/g, "")).filter((token) => token.length > 0);
  if (safe.length === 0) return "";
  const last = safe.length - 1;
  return safe
    .map((token, i) => (i === last && !isShortLatinToken(token) ? `"${token}"*` : `"${token}"`))
    .join(" ");
}

function extractLatinContentTerms(tokens: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const token of tokens) {
    if (LATIN_WORD_RE.test(token) && token.length >= 2 && !EN_STOPWORDS.has(token)) {
      terms.add(token);
    }
  }
  return [...terms];
}

function buildMatchTerms(normalized: string, strictTokens: readonly string[]): string[] {
  const out = new Set<string>();
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    out.add(match[0]);
  }
  for (const token of strictTokens) {
    if (LATIN_WORD_RE.test(token)) {
      out.add(token);
    }
  }
  return [...out];
}

export function buildRelaxedOrExpr(
  bigrams: readonly string[],
  latinTerms: readonly string[] = [],
): string {
  const clauses: string[] = [];
  for (const bg of bigrams) {
    const seg = segmentTextForFts(bg)
      .split(/\s+/)
      .filter((t) => t.length > 0)
      .map((t) => `"${t.replaceAll('"', '""')}"`)
      .join(" ");
    if (seg) clauses.push(`(${seg})`);
  }
  for (const term of latinTerms) {
    const escaped = term.replaceAll('"', '""');
    if (!escaped) continue;
    clauses.push(!isShortLatinToken(escaped) ? `"${escaped}"*` : `"${escaped}"`);
  }
  return clauses.join(" OR ");
}

export function parsePassageQuery(q: string, tutorialMode: boolean): ParsedPassageQuery {
  const normalized = normalizeTerm(q);
  const rawTerms = q
    .trim()
    .split(/\s+/)
    .map((t) => normalizeTerm(t))
    .filter((t) => t.length > 0);
  const exactTokens = exactPassageTokens(normalized);

  if (exactTokens.length > 0) {
    // 精确编号/版本不带 * 通配，不做停用词过滤，不开启宽松 OR，避免 P180 / 1.12.50 误混
    const strictExpr = rawTerms
      .map((t) => `"${segmentTextForFts(t).replaceAll('"', '""')}"`)
      .filter((t) => t !== '""')
      .join(" ");
    return {
      rawTerms,
      matchTerms: rawTerms,
      exactTokens,
      strictExpr,
      bigrams: extractCjkBigrams(normalized),
      latinTerms: [],
      relaxedExpr: "",
      isTutorialQuery: tutorialMode || TUTORIAL_QUERY_RE.test(q),
    };
  }

  const allTokens = tokenizeQuery(normalized);
  const filteredTokens = allTokens.filter((token) => !isEnglishStopword(token));
  const strictTokens = filteredTokens.length > 0 ? filteredTokens : allTokens;
  const strictExpr =
    strictTokens.length > 0
      ? buildFtsFromTokens(strictTokens)
      : buildFtsMatchExpression(normalized);

  const bigrams = extractCjkBigrams(normalized);
  const latinTerms = extractLatinContentTerms(strictTokens);
  const relaxedExpr =
    bigrams.length + latinTerms.length >= 2 ? buildRelaxedOrExpr(bigrams, latinTerms) : "";
  const contentMatchTerms = buildMatchTerms(normalized, strictTokens);

  return {
    rawTerms,
    matchTerms: contentMatchTerms.length > 0 ? contentMatchTerms : rawTerms,
    exactTokens,
    strictExpr,
    bigrams,
    latinTerms,
    relaxedExpr,
    isTutorialQuery: tutorialMode || TUTORIAL_QUERY_RE.test(q),
  };
}
