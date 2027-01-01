import { createHash } from "node:crypto";
import type {
  PassageContextResponse,
  PassageSearchDegradedReason,
  PassageSearchQuery,
  PassageSearchResponse,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { encodeCursor, resolveCursorOffset } from "./cursor.js";
import { recallAndMergePassages } from "./passage-recall.js";
import { parsePassageQuery } from "./query-terms.js";
import { hydratePassageRecord, slicePassageContent } from "./ranking.js";
import { isDocReadable } from "./read-gate.js";

/**
 * v3.6 双端共用原段取材内核编排入口（`domains/passages/retrieval.ts`，契约 06 / 07）：
 * - 只保留流水线编排，纯逻辑分别下沉至 `cursor` / `query-terms` / `read-gate` / `ranking`。
 */
export interface VectorRecallResult {
  readonly hits: ReadonlyArray<{ readonly passage_id: string; readonly score: number }>;
  readonly degraded_reason?: PassageSearchDegradedReason;
}

export interface VectorRecallProvider {
  recall(query: string, limit: number): Promise<VectorRecallResult>;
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

  async search(
    query: PassageSearchQuery,
    actor?: ActorFilter,
    options?: {
      readonly candidatePredicate?: (doc: RuntimeDocument) => boolean;
      readonly offsetOverride?: number;
      /** MCP 通道显式置 false，避免未授权私有域概念的别名造成侧信道泄露（#318）。 */
      readonly includeConceptAliases?: boolean;
    },
  ): Promise<PassageSearchResponse> {
    const libraryId = this.getLibraryId();
    const passagesEngine = this.store.passages;
    if (!passagesEngine) {
      return { items: [], next_cursor: null, total: 0 };
    }

    // 读者、查询或过滤条件改变会重排可见条目。游标只带摘要，不写入身份或查询明文。
    const reader = actor && "user_id" in actor ? [actor.user_id, actor.system_role] : actor?.kind;
    const scope = [
      reader,
      query.q,
      query.tutorial_mode,
      query.project_scope,
      query.dir_prefix,
      query.passage_kind,
    ];
    const scopeHash = createHash("sha256").update(JSON.stringify(scope)).digest("base64url");
    const indexEpoch = `${this.getIndexEpoch()}:${scopeHash}`;
    let offset = options?.offsetOverride;
    if (offset === undefined) {
      const cursorState = resolveCursorOffset(query.cursor, libraryId, indexEpoch);
      if (!cursorState.ok) {
        return {
          items: [],
          next_cursor: null,
          total: 0,
          cursor_invalidated: true,
        };
      }
      offset = cursorState.offset;
    }

    const parsed = parsePassageQuery(query.q, query.tutorial_mode);
    const pageEnd = offset + query.limit;
    const candidatePredicate = options?.candidatePredicate;
    const { scored, total, recallRoute, degradedReason } = await recallAndMergePassages({
      documentsById: this.store.documentsById,
      aliasGlossary: this.store.getOntology().alias_glossary,
      ...(options?.includeConceptAliases === false
        ? {}
        : { conceptsById: this.store.conceptsById }),
      passagesEngine,
      vectorProvider: this.vectorProvider,
      query,
      parsed,
      actor,
      pageEnd,
      ...(candidatePredicate ? { candidatePredicate: (_row, doc) => candidatePredicate(doc) } : {}),
    });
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
      recall_route: recallRoute,
      ...(degradedReason ? { degraded_reason: degradedReason } : {}),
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
