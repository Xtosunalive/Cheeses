import type { AliasGlossaryEntry, PassageSearchQuery } from "@cheeses/shared";
import { expandQueryWithAliasGlossary } from "../../core/alias-glossary-expand.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import type { PassageFtsHitRow, PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import { type ParsedPassageQuery, parsePassageQuery } from "./query-terms.js";
import { type ScoredPassage, compareScoredPassages, scorePassageCandidate } from "./ranking.js";
import { isDocReadable, matchesPassageFilters } from "./read-gate.js";
import type { VectorRecallProvider } from "./retrieval.js";

/**
 * 原段流式召回、别名扩展与有界 Top-K 合并（从 `domains/passages/retrieval.ts` 拆出）。
 * 不依赖 SQLite 具体实现，仅通过 `PassageRecallEngine` 端口迭代候选。
 */
interface PassageRecallEngine {
  iterateFts(matchExpr: string | null): Iterable<PassageFtsHitRow>;
  getById(passageId: string): PassageIndexRow | null;
}

export interface PassageRecallInput {
  readonly documentsById: ReadonlyMap<string, RuntimeDocument>;
  readonly aliasGlossary: readonly AliasGlossaryEntry[];
  readonly passagesEngine: PassageRecallEngine;
  readonly vectorProvider?: VectorRecallProvider;
  readonly query: PassageSearchQuery;
  readonly parsed: ParsedPassageQuery;
  readonly actor?: ActorFilter;
  readonly pageEnd: number;
  readonly hasActiveLinkForRow: (row: {
    document_id: string;
    block_id: string | null;
    start_line: number;
    end_line: number;
  }) => boolean;
}

export interface PassageRecallResult {
  readonly scored: ScoredPassage[];
  readonly total: number;
}

export async function recallAndMergePassages(
  input: PassageRecallInput,
): Promise<PassageRecallResult> {
  const {
    documentsById,
    aliasGlossary,
    passagesEngine,
    vectorProvider,
    query,
    parsed,
    actor,
    pageEnd,
    hasActiveLinkForRow,
  } = input;

  const scored: ScoredPassage[] = [];
  const seen = new Set<string>();
  let lastDocumentId: string | undefined;
  let lines: string[] = [];

  const consider = (
    row: PassageFtsHitRow,
    scoreBoost: number,
    terms: ParsedPassageQuery,
    alias?: string,
  ) => {
    if (seen.has(row.passage_id)) return;
    const doc = documentsById.get(row.document_id);
    if (!isDocReadable(doc, actor) || !matchesPassageFilters(row, doc, query)) return;
    if (lastDocumentId !== row.document_id) {
      lines = (doc.content_markdown ?? "").split(/\r?\n/);
      lastDocumentId = row.document_id;
    }
    const candidate = scorePassageCandidate(
      row,
      row.bm25_rank,
      scoreBoost,
      doc,
      terms,
      hasActiveLinkForRow(row),
      alias,
      lines
        .slice(row.start_line - 1, row.end_line)
        .join("\n")
        .trim(),
    );
    if (!candidate) return;
    seen.add(row.passage_id);
    scored.push(candidate);
    // 全量计数，分批只保留可能进入本页的记录，避免宽泛查询常驻所有原文。
    if (scored.length >= pageEnd + Math.max(256, pageEnd)) {
      scored.sort(compareScoredPassages);
      scored.length = pageEnd;
    }
  };

  const collect = (terms: ParsedPassageQuery, alias?: string) => {
    for (const row of passagesEngine.iterateFts(terms.strictExpr)) {
      consider(row, alias ? 0.9 : 1, terms, alias);
    }
    for (const row of passagesEngine.iterateFts(terms.relaxedExpr)) {
      consider(row, alias ? 0.35 : 0.4, terms, alias);
    }
  };

  collect(parsed);
  for (const { query: altQ, via } of expandQueryWithAliasGlossary(query.q, aliasGlossary)) {
    const alternate = parsePassageQuery(altQ, query.tutorial_mode);
    if (parsed.exactTokens.every((token) => alternate.exactTokens.includes(token))) {
      collect(alternate, via);
    }
  }
  if (vectorProvider) {
    for (const hit of await vectorProvider.recall(query.q, 50)) {
      const row = passagesEngine.getById(hit.passage_id);
      if (row) consider({ ...row, bm25_rank: -hit.score }, 0.5, parsed);
    }
  }

  scored.sort(compareScoredPassages);
  return { scored, total: seen.size };
}
