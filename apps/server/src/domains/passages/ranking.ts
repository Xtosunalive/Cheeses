import path from "node:path";
import {
  type PassageMatchMode,
  type PassageRecallSource,
  type PassageRecord,
  normalizeTerm,
} from "@cheeses/shared";
import { exactPassageTokens } from "../../core/passage-tokens.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import { tokenizeQuery } from "../../core/sqlite-fts.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import type { ParsedPassageQuery } from "./query-terms.js";

const LATIN_WORD_RE = /^[a-z0-9_]+$/;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;

/**
 * 对齐 SQLite FTS5 `unicode61` 分词边界：保留原始整词的同时，将含 `_` 的
 * `snake_case` 标识符拆出非空子词，避免 `mcp_search_memory` / `content_hash` 失配。
 */
function extractLatinWordsForUnicode61(text: string): string[] {
  const out: string[] = [];
  for (const token of tokenizeQuery(text)) {
    if (!LATIN_WORD_RE.test(token)) continue;
    out.push(token);
    if (token.includes("_")) {
      for (const part of token.split("_")) {
        if (part.length > 0) out.push(part);
      }
    }
  }
  return out;
}

function matchesLatinTerm(
  term: string,
  words: readonly string[],
  wordSet: ReadonlySet<string>,
): boolean {
  if (term.includes("_")) {
    const parts = term.split("_").filter((part) => part.length > 0);
    if (parts.length === 0) return wordSet.has(term);
    return parts.every((part) => matchesLatinTerm(part, words, wordSet));
  }
  if (term.length >= 3) {
    return words.some((word) => word.startsWith(term));
  }
  return wordSet.has(term);
}

/**
 * 校验别名召回候选确实命中了本次替换所用 `matchedAlias` 本身（AC-R21-01）：
 * 防止多词或中英混合别名在宽松 OR 路径下仅凭其余查询词误入并错标 `matched_alias`。
 */
function matchesAliasSelf(
  matchedAlias: string,
  haystackNorm: string,
  haystackLatinWords: readonly string[],
  haystackLatinSet: ReadonlySet<string>,
): boolean {
  const aliasNorm = normalizeTerm(matchedAlias);
  if (!aliasNorm) return false;
  const cjkRuns = [...aliasNorm.matchAll(CJK_RUN_RE)].map((m) => m[0]);
  const latinParts = extractLatinWordsForUnicode61(aliasNorm).filter((w) => !w.includes("_"));
  if (cjkRuns.length === 0 && latinParts.length === 0) {
    return haystackNorm.includes(aliasNorm);
  }
  for (const run of cjkRuns) {
    if (!haystackNorm.includes(run)) return false;
  }
  for (const part of latinParts) {
    if (!matchesLatinTerm(part, haystackLatinWords, haystackLatinSet)) return false;
  }
  return true;
}

/**
 * 原段正文按行切片、精确隔离校验、D4 实践优先校准与排序。
 */
export interface ScoredPassage {
  readonly record: PassageRecord;
  readonly semanticTier: number;
  readonly d4Tier: number;
  readonly directTier: number;
  readonly hasDate: number;
  readonly eventDate: string;
  readonly coverage: number;
  readonly bm25: number;
}

export function slicePassageContent(
  markdown: string | undefined,
  startLine: number,
  endLine: number,
): string {
  if (!markdown) return "";
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const from = Math.max(0, startLine - 1);
  const to = Math.max(from + 1, endLine);
  return lines.slice(from, to).join("\n").trim();
}

export function hasExactTokenMatch(haystackNorm: string, exactTokenNorm: string): boolean {
  return exactPassageTokens(haystackNorm).includes(exactTokenNorm);
}

export function hydratePassageRecord(
  row: PassageIndexRow,
  doc: RuntimeDocument,
  content: string,
  matchMode?: PassageMatchMode,
  recallSource?: PassageRecallSource,
): PassageRecord {
  const rawDir = path.posix.dirname(doc.document.relative_path);
  return {
    passage_id: row.passage_id,
    document_id: row.document_id,
    source_root: doc.document.source_root,
    relative_path: doc.document.relative_path,
    dir_path: rawDir === "." ? "" : rawDir,
    document_title: doc.document.title,
    heading_path: [...row.heading_path],
    passage_kind: row.passage_kind,
    block_id: row.block_id,
    start_line: row.start_line,
    end_line: row.end_line,
    char_count: row.char_count,
    passage_hash: row.passage_hash,
    anchors: row.anchors,
    event_date: row.event_date,
    ordinal: row.ordinal,
    content,
    match_mode: matchMode,
    ...(recallSource ? { recall_source: recallSource } : {}),
    pii_tagged: doc.pii_tagged,
  };
}

export function scorePassageCandidate(
  row: PassageIndexRow,
  bm25Rank: number,
  scoreBoost: number,
  doc: RuntimeDocument,
  parsed: ParsedPassageQuery,
  matchedAlias?: string,
  content = slicePassageContent(doc.content_markdown, row.start_line, row.end_line),
  recallSource: PassageRecallSource = "fts",
): ScoredPassage | null {
  const haystackNorm = normalizeTerm(
    `${row.heading_path.join(" ")} ${content} ${row.anchors.codes.join(" ")} ${row.anchors.versions.join(" ")} ${row.anchors.tags.join(" ")} ${row.anchors.wikilinks.join(" ")}`,
  );

  // 精确编号/版本硬隔离校验
  if (parsed.exactTokens.length > 0) {
    const allExactMatched = parsed.exactTokens.every(
      (tok) =>
        row.anchors.codes.includes(tok) ||
        row.anchors.versions.includes(tok) ||
        hasExactTokenMatch(haystackNorm, tok),
    );
    if (!allExactMatched) return null;
  }

  const needLatinTokens =
    Boolean(matchedAlias) ||
    parsed.latinTerms.length > 0 ||
    parsed.matchTerms.some((term) => LATIN_WORD_RE.test(term));
  const haystackLatinWords = needLatinTokens ? extractLatinWordsForUnicode61(haystackNorm) : [];
  const haystackLatinSet = needLatinTokens ? new Set(haystackLatinWords) : new Set<string>();

  // 别名扩展硬校验（AC-R21-01）：仅真正命中别名自身的候选才允许经别名路径返回并标 matched_alias
  if (
    matchedAlias &&
    recallSource === "fts" &&
    !matchesAliasSelf(matchedAlias, haystackNorm, haystackLatinWords, haystackLatinSet)
  ) {
    return null;
  }

  // 宽松召回覆盖率过滤（中文双字保持 >=50%，含拉丁实词时要求 >=40% 且 ≥3 词至少命中 2 词；语义向量补位豁免，ADR-124 / #336）
  let coverage = 1.0;
  const totalRelaxedTerms = parsed.bigrams.length + parsed.latinTerms.length;
  if (totalRelaxedTerms > 0) {
    const matchedBigrams = parsed.bigrams.filter((bg) => haystackNorm.includes(bg)).length;
    const matchedLatin = parsed.latinTerms.filter((term) =>
      matchesLatinTerm(term, haystackLatinWords, haystackLatinSet),
    ).length;
    const matchedTotal = matchedBigrams + matchedLatin;
    coverage = matchedTotal / totalRelaxedTerms;
    if (recallSource === "fts" && scoreBoost < 1.0) {
      if (parsed.latinTerms.length === 0) {
        if (coverage < 0.5) return null;
      } else if (coverage < 0.4 || (totalRelaxedTerms >= 3 && matchedTotal < 2)) {
        return null;
      }
    }
  }

  const allTermsPresent = parsed.matchTerms.every((term) =>
    LATIN_WORD_RE.test(term)
      ? matchesLatinTerm(term, haystackLatinWords, haystackLatinSet)
      : haystackNorm.includes(term),
  );
  const matchMode: PassageMatchMode = allTermsPresent ? "same_passage" : "scattered";

  // D4 排序：tutorial_mode 优先 blockquote/教程；否则实践/callout 或已有更正/后续优先于普通 blockquote
  const isTutorialBlock = row.passage_kind === "blockquote" || row.anchors.tags.includes("教程");
  const d4Tier = parsed.isTutorialQuery
    ? isTutorialBlock
      ? 2
      : 1
    : row.passage_kind === "blockquote"
      ? 1
      : 2;

  const record = hydratePassageRecord(row, doc, content, matchMode, recallSource);
  return {
    record: matchedAlias ? { ...record, matched_alias: matchedAlias } : record,
    semanticTier: recallSource === "semantic" ? 0 : 1,
    d4Tier,
    directTier: matchedAlias ? 0 : 1,
    hasDate: row.event_date ? 1 : 0,
    eventDate: row.event_date ?? "",
    coverage,
    bm25: bm25Rank,
  };
}

export function compareScoredPassages(a: ScoredPassage, b: ScoredPassage): number {
  if (b.semanticTier !== a.semanticTier) return b.semanticTier - a.semanticTier;
  if (a.semanticTier === 0 && b.semanticTier === 0) {
    return a.bm25 - b.bm25 || a.record.passage_id.localeCompare(b.record.passage_id);
  }
  if (b.d4Tier !== a.d4Tier) return b.d4Tier - a.d4Tier;
  if (b.directTier !== a.directTier) return b.directTier - a.directTier;
  const modeA = a.record.match_mode === "same_passage" ? 1 : 0;
  const modeB = b.record.match_mode === "same_passage" ? 1 : 0;
  if (modeB !== modeA) return modeB - modeA;
  if (b.hasDate !== a.hasDate) return b.hasDate - a.hasDate;
  if (a.hasDate === 1 && b.hasDate === 1 && b.eventDate !== a.eventDate) {
    return b.eventDate.localeCompare(a.eventDate);
  }
  if (a.hasDate === 0 && b.hasDate === 0) {
    const pathCmp = a.record.relative_path.localeCompare(b.record.relative_path);
    if (pathCmp !== 0) return pathCmp;
    return a.record.start_line - b.record.start_line;
  }
  if (b.coverage !== a.coverage) return b.coverage - a.coverage;
  return a.bm25 - b.bm25 || a.record.passage_id.localeCompare(b.record.passage_id);
}
