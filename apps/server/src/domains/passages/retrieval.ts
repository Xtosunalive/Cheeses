import { createHash } from "node:crypto";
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
    const passagesEngine = this.store.passages;
    if (!passagesEngine) {
      return { items: [], next_cursor: null, total: 0 };
    }

    const activeLinks = passagesEngine
      .listActivePassageLinks()
      .filter(
        (link) =>
          isDocReadable(this.store.documentsById.get(link.source_document_id), actor) &&
          isDocReadable(this.store.documentsById.get(link.target_document_id), actor),
      );
    // 读者或关联改变会重排可见条目。游标只带摘要，不写入身份、查询或关联明文。
    const reader = actor && "user_id" in actor ? [actor.user_id, actor.system_role] : actor?.kind;
    const scope = [
      reader,
      query.q,
      query.tutorial_mode,
      query.project_scope,
      query.dir_prefix,
      query.passage_kind,
      activeLinks,
    ];
    const scopeHash = createHash("sha256").update(JSON.stringify(scope)).digest("base64url");
    const indexEpoch = `${this.getIndexEpoch()}:${scopeHash}`;
    const cursorState = resolveCursorOffset(query.cursor, libraryId, indexEpoch);
    if (!cursorState.ok) {
      return {
        items: [],
        next_cursor: null,
        total: 0,
        cursor_invalidated: true,
      };
    }

    const offset = cursorState.offset;
    const parsed = parsePassageQuery(query.q, query.tutorial_mode);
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
    const seen = new Set<string>();
    const pageEnd = offset + query.limit;
    let lastDocumentId: string | undefined;
    let lines: string[] = [];
    const consider = (
      row: PassageFtsHitRow,
      scoreBoost: number,
      terms: ParsedPassageQuery,
      alias?: string,
    ) => {
      if (seen.has(row.passage_id)) return;
      const doc = this.store.documentsById.get(row.document_id);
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
    const glossary = this.store.getOntology().alias_glossary;
    for (const { query: altQ, via } of expandQueryWithAliasGlossary(query.q, glossary)) {
      const alternate = parsePassageQuery(altQ, query.tutorial_mode);
      if (parsed.exactTokens.every((token) => alternate.exactTokens.includes(token))) {
        collect(alternate, via);
      }
    }
    if (this.vectorProvider) {
      for (const hit of await this.vectorProvider.recall(query.q, 50)) {
        const row = passagesEngine.getById(hit.passage_id);
        if (row) consider({ ...row, bm25_rank: -hit.score }, 0.5, parsed);
      }
    }

    scored.sort(compareScoredPassages);
    const total = seen.size;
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
