import type {
  AliasGlossaryEntry,
  IgnorePathEntry,
  PendingConcept,
  SearchConceptHit,
} from "@cheeses/shared";
import { expandQueryWithAliases } from "../../core/alias-glossary-expand.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument } from "../../core/read-model.js";
import { buildFtsMatchExpression } from "../../core/sqlite-fts.js";
import { conceptHitFromRecord } from "../../core/sqlite-search.js";
import {
  createVisibleDocShortNamePredicate,
  isHiddenWikilinkPending,
} from "../../core/visible-doc-link-filter.js";
import { buildSearchIndexEpoch, encodeSearchCursor, resolveSearchCursorOffset } from "./cursor.js";

/**
 * 概念类别独立分页查询（M35）：
 * - 复用 `matchConceptIdsFts` 分批召回已确认活跃概念，合并按既有规则可见的待确认候选并稳定去重；
 * - 权限过滤先于计数与分页，不以固定预取上限截断后续可见项。
 */
const CONCEPT_FTS_BATCH_SIZE = 100;

export interface ConceptSearchPageStore {
  readonly documentsById?: ReadonlyMap<string, RuntimeDocument>;
  readonly conceptsById: ReadonlyMap<string, RuntimeConcept>;
  readonly pendingConcepts: ReadonlyMap<string, PendingConcept>;
  getMeta(): { readonly currentOntologyVersion: number; readonly lastSyncedAt: string | null };
  getOntology(): {
    readonly alias_glossary: readonly AliasGlossaryEntry[];
    readonly ignore_paths?: readonly IgnorePathEntry[];
  };
  matchConceptIdsFts(query: string, limit: number, offset?: number): string[];
}

export interface ConceptSearchPageResult {
  readonly items: SearchConceptHit[];
  readonly total: number;
  readonly next_cursor: string | null;
  readonly cursor_invalidated?: boolean;
}

export function paginateConceptSearch(input: {
  readonly store: ConceptSearchPageStore;
  readonly q: string;
  readonly limit: number;
  readonly cursor?: string;
  readonly libraryId: string;
  readonly actor?: ActorFilter;
}): ConceptSearchPageResult {
  const { store, q, limit, cursor, libraryId, actor } = input;
  const meta = store.getMeta();
  const indexEpoch = buildSearchIndexEpoch({
    ontologyVersion: meta.currentOntologyVersion,
    lastSyncedAt: meta.lastSyncedAt,
    actor,
    query: q,
    scope: "concepts",
  });
  const cursorState = resolveSearchCursorOffset(cursor, libraryId, indexEpoch);
  if (!cursorState.ok) {
    return { items: [], total: 0, next_cursor: null, cursor_invalidated: true };
  }

  if (!buildFtsMatchExpression(q)) {
    return { items: [], total: 0, next_cursor: null };
  }

  const glossary = store.getOntology().alias_glossary ?? [];
  const expanded = expandQueryWithAliases(q, glossary, store.conceptsById).map(
    (entry) => entry.query,
  );
  const queryVariants = [q, ...expanded];

  const allHits: SearchConceptHit[] = [];
  const seenIds = new Set<string>();

  for (const variantQ of queryVariants) {
    if (!buildFtsMatchExpression(variantQ)) continue;
    let batchOffset = 0;
    while (true) {
      const batch = store.matchConceptIdsFts(variantQ, CONCEPT_FTS_BATCH_SIZE, batchOffset);
      for (const conceptId of batch) {
        if (seenIds.has(conceptId)) continue;
        const record = store.conceptsById.get(conceptId);
        if (!record || record.concept.lifecycle !== "active") continue;
        seenIds.add(conceptId);
        allHits.push(conceptHitFromRecord(record, variantQ));
      }
      if (batch.length < CONCEPT_FTS_BATCH_SIZE) break;
      batchOffset += CONCEPT_FTS_BATCH_SIZE;
    }
  }

  const isVisibleDocShortName = store.documentsById
    ? createVisibleDocShortNamePredicate(
        store.documentsById,
        store.getOntology().ignore_paths ?? [],
        actor,
      )
    : undefined;
  const variantLowers = queryVariants.map((v) => v.trim().toLowerCase()).filter(Boolean);
  const pendingMatches: PendingConcept[] = [];
  for (const pending of store.pendingConcepts.values()) {
    if (seenIds.has(pending.pending_key)) continue;
    if (!canActorSeeAuthor(actor, pending.owner_user_id)) continue;
    if (isVisibleDocShortName && isHiddenWikilinkPending(pending, isVisibleDocShortName)) continue;
    const nameLower = pending.name.toLowerCase();
    if (!variantLowers.some((qLower) => nameLower.includes(qLower))) continue;
    pendingMatches.push(pending);
  }
  pendingMatches.sort(
    (a, b) => a.name.localeCompare(b.name) || a.pending_key.localeCompare(b.pending_key),
  );
  for (const pending of pendingMatches) {
    seenIds.add(pending.pending_key);
    allHits.push({
      id: pending.pending_key,
      pending_key: pending.pending_key,
      name: pending.name,
      aliases: [],
      certification: "pending",
      summary: "",
      snippet: pending.name,
      match_field: "name",
      note_path: "",
      owner_user_id: pending.owner_user_id ?? null,
    });
  }

  const total = allHits.length;
  const offset = cursorState.offset;
  const items = allHits.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  const nextCursor =
    nextOffset < total
      ? encodeSearchCursor({ library_id: libraryId, index_epoch: indexEpoch, offset: nextOffset })
      : null;

  return { items, total, next_cursor: nextCursor };
}
