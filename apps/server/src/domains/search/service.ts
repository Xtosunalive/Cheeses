import type { ConceptWakeupResponse, SearchQuery, SearchResponse } from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { paginateConceptSearch } from "./concept-page.js";
import { paginateDocumentSearch } from "./document-page.js";

/**
 * Query-side facade for read-only search and wakeup queries (contract 07 §2.2 / M35):
 * - `search`: 编排快捷聚合短列表（scope="all"）与工作台文档/概念独立续读（scope="documents"|"concepts"）；
 * - `wakeup`: FTS5 reverse wakeup of historical unlinked document fragments (AC-R4-05).
 */
export class SearchService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly getLibraryId: () => string = () => "default",
    private readonly snippetSanitizer?: (text: string) => string,
  ) {}

  search(query: SearchQuery, actor?: ActorFilter): SearchResponse {
    const scope = query.scope ?? "all";
    const libraryId = this.getLibraryId();

    if (scope === "documents") {
      const docPage = paginateDocumentSearch({
        store: this.store,
        q: query.q,
        limit: query.limit,
        cursor: query.cursor,
        libraryId,
        actor,
        snippetSanitizer: this.snippetSanitizer,
      });
      return {
        concepts: [],
        documents: docPage.items,
        documents_next_cursor: docPage.next_cursor,
        documents_total: docPage.total,
        ...(docPage.cursor_invalidated ? { cursor_invalidated: true } : {}),
      };
    }

    if (scope === "concepts") {
      const conceptPage = paginateConceptSearch({
        store: this.store,
        q: query.q,
        limit: query.limit,
        cursor: query.cursor,
        libraryId,
        actor,
      });
      return {
        concepts: conceptPage.items,
        documents: [],
        concepts_next_cursor: conceptPage.next_cursor,
        concepts_total: conceptPage.total,
        ...(conceptPage.cursor_invalidated ? { cursor_invalidated: true } : {}),
      };
    }

    const docPage = paginateDocumentSearch({
      store: this.store,
      q: query.q,
      limit: query.limit,
      libraryId,
      actor,
      snippetSanitizer: this.snippetSanitizer,
    });
    const conceptPage = paginateConceptSearch({
      store: this.store,
      q: query.q,
      limit: query.limit,
      libraryId,
      actor,
    });
    return {
      concepts: conceptPage.items,
      documents: docPage.items,
      documents_next_cursor: docPage.next_cursor,
      documents_total: docPage.total,
      concepts_next_cursor: conceptPage.next_cursor,
      concepts_total: conceptPage.total,
    };
  }

  wakeup(conceptId: string, actor?: ActorFilter): ConceptWakeupResponse {
    return this.store.wakeup(conceptId, actor);
  }
}
