import type {
  AliasGlossaryEntry,
  PassageRecallRoute,
  PassageRecallSource,
  PassageSearchDegradedReason,
  PassageSearchQuery,
} from "@cheeses/shared";
import {
  type ConceptAliasRecord,
  expandQueryWithAliases,
} from "../../core/alias-glossary-expand.js";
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
  readonly conceptsById?: ReadonlyMap<string, ConceptAliasRecord>;
  readonly passagesEngine: PassageRecallEngine;
  readonly vectorProvider?: VectorRecallProvider;
  readonly query: PassageSearchQuery;
  readonly parsed: ParsedPassageQuery;
  readonly actor?: ActorFilter;
  readonly pageEnd: number;
  /**
   * v3.7 W3（UI-R24-05 修复）可选前置谓词：在**评分与截断之前**逐候选调用（可读性
   * 与既有过滤之后）；返回 false 的候选不进入候选池、不占截断名额。省略时行为与
   * 旧版完全一致（证据召回注入可见性/授权范围/项目谓词，检索内核本身零改动）。
   */
  readonly candidatePredicate?: (row: PassageFtsHitRow, doc: RuntimeDocument) => boolean;
}

export interface PassageRecallResult {
  readonly scored: ScoredPassage[];
  readonly total: number;
  readonly recallRoute: PassageRecallRoute;
  readonly degradedReason?: PassageSearchDegradedReason;
}

export async function recallAndMergePassages(
  input: PassageRecallInput,
): Promise<PassageRecallResult> {
  const {
    documentsById,
    aliasGlossary,
    conceptsById,
    passagesEngine,
    vectorProvider,
    query,
    parsed,
    actor,
    pageEnd,
    candidatePredicate,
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
    recallSource: PassageRecallSource = "fts",
  ) => {
    if (seen.has(row.passage_id)) return;
    const doc = documentsById.get(row.document_id);
    if (!isDocReadable(doc, actor) || !matchesPassageFilters(row, doc, query)) return;
    // 前置谓词在评分与截断之前：范围外/不可见候选不占截断名额（可选，缺省零改动）。
    if (candidatePredicate && !candidatePredicate(row, doc!)) return;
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
      alias,
      lines
        .slice(row.start_line - 1, row.end_line)
        .join("\n")
        .trim(),
      recallSource,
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

  const collectStrict = (terms: ParsedPassageQuery, alias?: string) => {
    for (const row of passagesEngine.iterateFts(terms.strictExpr)) {
      consider(row, alias ? 0.9 : 1, terms, alias);
    }
  };
  const collectRelaxed = (terms: ParsedPassageQuery, alias?: string) => {
    for (const row of passagesEngine.iterateFts(terms.relaxedExpr)) {
      consider(row, alias ? 0.35 : 0.4, terms, alias);
    }
  };

  const expandedAlternates: Array<{
    readonly alternate: ParsedPassageQuery;
    readonly via: string;
  }> = [];
  for (const { query: altQ, via, source } of expandQueryWithAliases(
    query.q,
    aliasGlossary,
    conceptsById,
  )) {
    const alternate = parsePassageQuery(altQ, query.tutorial_mode);
    if (
      parsed.exactTokens.every((token) => token === source || alternate.exactTokens.includes(token))
    ) {
      expandedAlternates.push({ alternate, via });
    }
  }

  // 先收齐全部严格命中（原词优先于别名），再收宽松 OR 回退，避免双词共享词别名被原词宽松命中抢占
  collectStrict(parsed);
  for (const { alternate, via } of expandedAlternates) {
    collectStrict(alternate, via);
  }
  collectRelaxed(parsed);
  for (const { alternate, via } of expandedAlternates) {
    collectRelaxed(alternate, via);
  }
  let recallRoute: PassageRecallRoute = "fts_only";
  let degradedReason: PassageSearchDegradedReason | undefined;

  // ADR-124：精确编号/版本（exactTokens.length > 0）硬短路走 FTS（100% 零噪零幻觉）
  if (parsed.exactTokens.length > 0) {
    recallRoute = "exact_fts";
  } else if (vectorProvider) {
    const vecRes = await vectorProvider.recall(query.q, 50);
    if (vecRes.degraded_reason) {
      recallRoute = "fts_only";
      degradedReason = vecRes.degraded_reason;
    } else {
      recallRoute = "hybrid_semantic";
      for (const hit of vecRes.hits) {
        const row = passagesEngine.getById(hit.passage_id);
        if (row) consider({ ...row, bm25_rank: -hit.score }, 0.5, parsed, undefined, "semantic");
      }
    }
  }

  scored.sort(compareScoredPassages);
  return { scored, total: seen.size, recallRoute, degradedReason };
}
