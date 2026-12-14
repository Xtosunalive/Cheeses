import type {
  PassageContextResponse,
  PassageSearchQuery,
  PassageSearchResponse,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageFtsHitRow } from "../../core/sqlite-passage-ops.js";
import { encodeCursor, resolveCursorOffset } from "./cursor.js";
import { parsePassageQuery } from "./query-terms.js";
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
    const candidateMap = new Map<string, { row: PassageFtsHitRow; scoreBoost: number }>();

    if (parsed.strictExpr) {
      for (const row of passagesEngine.queryFts(parsed.strictExpr, 200)) {
        candidateMap.set(row.passage_id, { row, scoreBoost: 1.0 });
      }
    }

    // 中文双字覆盖率放宽部分匹配（严格匹配不足且不含精确编号锁定）
    if (candidateMap.size < query.limit + offset && parsed.relaxedExpr) {
      for (const row of passagesEngine.queryFts(parsed.relaxedExpr, 200)) {
        if (!candidateMap.has(row.passage_id)) {
          candidateMap.set(row.passage_id, { row, scoreBoost: 0.4 });
        }
      }
    }

    if (this.vectorProvider) {
      const vecHits = await this.vectorProvider.recall(query.q, 50);
      for (const hit of vecHits) {
        if (!candidateMap.has(hit.passage_id)) {
          const row = passagesEngine.getById(hit.passage_id);
          if (row) {
            candidateMap.set(hit.passage_id, {
              row: { ...row, bm25_rank: -hit.score },
              scoreBoost: 0.5,
            });
          }
        }
      }
    }

    const scored: ScoredPassage[] = [];
    for (const { row, scoreBoost } of candidateMap.values()) {
      const doc = this.store.documentsById.get(row.document_id);
      if (!isDocReadable(doc, actor)) continue;
      if (!matchesPassageFilters(row, doc, query)) continue;

      const candidate = scorePassageCandidate(row, row.bm25_rank, scoreBoost, doc, parsed);
      if (candidate) {
        scored.push(candidate);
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
