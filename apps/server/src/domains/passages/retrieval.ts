import type {
  PassageContextResponse,
  PassageSearchQuery,
  PassageSearchResponse,
} from "@cheeses/shared";
import { expandQueryWithAliasGlossary } from "../../core/alias-glossary-expand.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageFtsHitRow } from "../../core/sqlite-passage-ops.js";
import { encodeCursor, resolveCursorOffset } from "./cursor.js";
import { type ParsedPassageQuery, parsePassageQuery } from "./query-terms.js";
import {
  type ScoredPassage,
  compareScoredPassages,
  hydratePassageRecord,
  scorePassageCandidate,
  slicePassageContent,
} from "./ranking.js";
import { isDocReadable, matchesPassageFilters } from "./read-gate.js";

/**
 * v3.6 双端共用原段取材内核编排入口（`domains/passages/retrieval.ts`，契约 06 / 07）：
 * - 只保留流水线编排，纯逻辑分别下沉至 `cursor` / `query-terms` / `read-gate` / `ranking`。
 */
export interface VectorRecallProvider {
  recall(
    query: string,
    limit: number,
  ): Promise<ReadonlyArray<{ readonly passage_id: string; readonly score: number }>>;
}

export class PassageRetrievalService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly getLibraryId: () => string = () => "default",
    private readonly vectorProvider?: VectorRecallProvider,
  ) {}

  private getIndexEpoch(): string {
    const meta = this.store.getMeta();
    return `${meta.currentOntologyVersion}:${meta.lastSyncedAt ?? ""}`;
  }

  async search(query: PassageSearchQuery, actor?: ActorFilter): Promise<PassageSearchResponse> {
    const libraryId = this.getLibraryId();
    const indexEpoch = this.getIndexEpoch();
    const cursorState = resolveCursorOffset(query.cursor, libraryId, indexEpoch);
    if (!cursorState.ok) {
      return {
        items: [],
        next_cursor: null,
        total: 0,
        cursor_invalidated: true,
      };
    }

    const passagesEngine = this.store.passages;
    if (!passagesEngine) {
      return { items: [], next_cursor: null, total: 0 };
    }

    const offset = cursorState.offset;
    const parsed = parsePassageQuery(query.q, query.tutorial_mode);
    interface CandidateAttempt {
      row: PassageFtsHitRow;
      scoreBoost: number;
      matchedParsed: ParsedPassageQuery;
      matchedAlias?: string;
    }
    // 同一原段允许保留多路召回尝试（如原词放宽命中未达 50% 覆盖率时，仍可由别名扩展命中接住）
    const candidateMap = new Map<string, CandidateAttempt[]>();
    const addCandidate = (attempt: CandidateAttempt) => {
      const list = candidateMap.get(attempt.row.passage_id);
      if (list) {
        list.push(attempt);
      } else {
        candidateMap.set(attempt.row.passage_id, [attempt]);
      }
    };

    if (parsed.strictExpr) {
      for (const row of passagesEngine.queryFts(parsed.strictExpr, 200)) {
        addCandidate({ row, scoreBoost: 1.0, matchedParsed: parsed });
      }
    }

    // 中文双字覆盖率放宽部分匹配（触发条件独立于 offset，保证游标翻页确定性）
    if (candidateMap.size < 200 && parsed.relaxedExpr) {
      for (const row of passagesEngine.queryFts(parsed.relaxedExpr, 200)) {
        if (!candidateMap.has(row.passage_id)) {
          addCandidate({ row, scoreBoost: 0.4, matchedParsed: parsed });
        }
      }
    }

    // 全局别名词典双向查询扩展（ADR-113：同 D4 下原词直接命中优先，别名命中带 matched_alias）
    const glossary = this.store.getOntology().alias_glossary;
    for (const { query: altQ, via } of expandQueryWithAliasGlossary(query.q, glossary)) {
      const altParsed = parsePassageQuery(altQ, query.tutorial_mode);
      if (altParsed.strictExpr) {
        for (const row of passagesEngine.queryFts(altParsed.strictExpr, 200)) {
          addCandidate({
            row,
            scoreBoost: 0.9,
            matchedParsed: altParsed,
            matchedAlias: via,
          });
        }
      }
      if (candidateMap.size < 200 && altParsed.relaxedExpr) {
        for (const row of passagesEngine.queryFts(altParsed.relaxedExpr, 200)) {
          addCandidate({
            row,
            scoreBoost: 0.35,
            matchedParsed: altParsed,
            matchedAlias: via,
          });
        }
      }
    }

    if (this.vectorProvider) {
      const vecHits = await this.vectorProvider.recall(query.q, 50);
      for (const hit of vecHits) {
        if (!candidateMap.has(hit.passage_id)) {
          const row = passagesEngine.getById(hit.passage_id);
          if (row) {
            addCandidate({
              row: { ...row, bm25_rank: -hit.score },
              scoreBoost: 0.5,
              matchedParsed: parsed,
            });
          }
        }
      }
    }

    const activeLinks = passagesEngine.listActivePassageLinks();
    const hasActiveLinkForRow = (row: {
      document_id: string;
      block_id: string | null;
      start_line: number;
      end_line: number;
    }): boolean =>
      activeLinks.some((link) => {
        if (link.source_document_id === row.document_id) {
          if (link.source_block_id && row.block_id && link.source_block_id === row.block_id) {
            return true;
          }
          if (!(link.source_end_line < row.start_line || link.source_start_line > row.end_line)) {
            return true;
          }
        }
        if (link.target_document_id === row.document_id) {
          if (link.target_block_id && row.block_id && link.target_block_id === row.block_id) {
            return true;
          }
          if (!(link.target_end_line < row.start_line || link.target_start_line > row.end_line)) {
            return true;
          }
        }
        return false;
      });

    const scored: ScoredPassage[] = [];
    for (const attempts of candidateMap.values()) {
      const firstRow = attempts[0]?.row;
      if (!firstRow) continue;
      const doc = this.store.documentsById.get(firstRow.document_id);
      if (!isDocReadable(doc, actor)) continue;
      if (!matchesPassageFilters(firstRow, doc, query)) continue;

      const hasLink = hasActiveLinkForRow(firstRow);
      // 按召回优先级依次打分，首个通过覆盖率与精确编号校验的尝试生效（原词优先于别名）
      for (const { row, scoreBoost, matchedParsed, matchedAlias } of attempts) {
        const candidate = scorePassageCandidate(
          row,
          row.bm25_rank,
          scoreBoost,
          doc,
          matchedParsed,
          hasLink,
          matchedAlias,
        );
        if (candidate) {
          scored.push(candidate);
          break;
        }
      }
    }

    scored.sort(compareScoredPassages);

    const total = scored.length;
    const pageItems = scored.slice(offset, offset + query.limit).map((item) => item.record);
    const nextOffset = offset + pageItems.length;
    const nextCursor =
      nextOffset < total
        ? encodeCursor({
            library_id: libraryId,
            index_epoch: indexEpoch,
            offset: nextOffset,
          })
        : null;

    return {
      items: pageItems,
      next_cursor: nextCursor,
      total,
    };
  }

  getContext(
    passageId: string,
    before: number,
    after: number,
    actor?: ActorFilter,
  ): PassageContextResponse | null {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return null;
    const targetRow = passagesEngine.getById(passageId);
    if (!targetRow) return null;

    const doc = this.store.documentsById.get(targetRow.document_id);
    if (!isDocReadable(doc, actor)) return null;

    const adj = passagesEngine.listAdjacent(
      targetRow.document_id,
      targetRow.ordinal,
      before,
      after,
    );
    return {
      target: hydratePassageRecord(
        targetRow,
        doc,
        slicePassageContent(doc.content_markdown, targetRow.start_line, targetRow.end_line),
      ),
      before: adj.before.map((r) =>
        hydratePassageRecord(
          r,
          doc,
          slicePassageContent(doc.content_markdown, r.start_line, r.end_line),
        ),
      ),
      after: adj.after.map((r) =>
        hydratePassageRecord(
          r,
          doc,
          slicePassageContent(doc.content_markdown, r.start_line, r.end_line),
        ),
      ),
    };
  }
}
