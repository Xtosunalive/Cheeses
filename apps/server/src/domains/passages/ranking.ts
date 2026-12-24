import path from "node:path";
import {
  type PassageMatchMode,
  type PassageRecallSource,
  type PassageRecord,
  normalizeTerm,
} from "@cheeses/shared";
import { exactPassageTokens } from "../../core/passage-tokens.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import type { ParsedPassageQuery } from "./query-terms.js";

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

  // 中文双字覆盖率过滤（仅对 FTS 宽松召回过滤低于 50% 覆盖的噪声；语义向量补位豁免此过滤，ADR-124）
  let coverage = 1.0;
  if (parsed.bigrams.length > 0) {
    const matched = parsed.bigrams.filter((bg) => haystackNorm.includes(bg)).length;
    coverage = matched / parsed.bigrams.length;
    if (recallSource === "fts" && scoreBoost < 1.0 && coverage < 0.5) return null;
  }

  const allTermsPresent = parsed.rawTerms.every((t) => haystackNorm.includes(t));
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

  const record = hydratePassageRecord(
    row,
    doc,
    content,
    matchMode,
    recallSource === "semantic" ? "semantic" : undefined,
  );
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
