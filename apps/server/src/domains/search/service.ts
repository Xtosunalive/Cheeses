import type { ConceptWakeupResponse, SearchQuery, SearchResponse } from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * Query-side facade for the M4 read-only queries (contract 07 §2.2):
 * - `search`: global floating ⌘K aggregate search over concepts, aliases, key points,
 *   free properties, and document bodies (AC-R5-03);
 * - `wakeup`: FTS5 reverse wakeup of historical unlinked document fragments (AC-R4-05).
 * The retrieval algorithm (B) lives entirely in the ReadModelStore; the unknown-concept
 * 404 CheesesError raised by the store is propagated verbatim — this service stays a
 * pure delegate and never reimplements retrieval.
 */
export class SearchService {
  private readonly store: ReadModelStore;

  constructor(store: ReadModelStore) {
    this.store = store;
  }

  search(query: SearchQuery, actor?: ActorFilter): SearchResponse {
    return this.store.search(query, actor);
  }

  wakeup(conceptId: string, actor?: ActorFilter): ConceptWakeupResponse {
    return this.store.wakeup(conceptId, actor);
  }
}
