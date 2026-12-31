import type {
  AliasGlossaryEntry,
  IgnorePathEntry,
  PendingConcept,
  SearchConceptHit,
  SearchDocumentHit,
  SearchQuery,
  SearchResponse,
} from "@cheeses/shared";
import { expandQueryWithAliases } from "./alias-glossary-expand.js";
import { buildDocumentSearchHit } from "./document-search-hits.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument } from "./read-model.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import {
  buildDocumentExactHaystack,
  buildDocumentFtsMatchExpression,
  buildFtsMatchExpression,
  matchesExactQueryTokens,
  tokenizeQuery,
} from "./sqlite-fts.js";
import {
  createVisibleDocShortNamePredicate,
  isHiddenWikilinkPending,
} from "./visible-doc-link-filter.js";

/**
 * ⌘K aggregate search (contract 07 §2.2), read-only over the derived index.
 * FTS5 only RECALLS candidate ids; snippets, excerpts and `L{n}` locators are
 * always recomputed from the ORIGINAL text/fields by line scan — never from
 * the segmented FTS content columns.
 */

/** Minimal read surface the search algorithms need from the store. */
export interface SearchableStore {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly getOntology?: () => {
    readonly alias_glossary: readonly AliasGlossaryEntry[];
    readonly ignore_paths?: readonly IgnorePathEntry[];
  };
}

export function conceptHitFromRecord(record: RuntimeConcept, rawQuery: string): SearchConceptHit {
  const c = record.concept;
  const q = rawQuery.trim().toLowerCase();
  const contains = (value: string): boolean => value.toLowerCase().includes(q);

  let matchField: SearchConceptHit["match_field"] = "name";
  let snippet = c.summary.trim() || c.name;
  if (contains(c.name)) {
    matchField = "name";
    snippet = c.summary.trim() || c.name;
  } else if (c.aliases.some(contains)) {
    matchField = "alias";
    snippet = c.aliases.find(contains) ?? c.name;
  } else if (contains(c.summary)) {
    matchField = "summary";
    snippet = c.summary;
  } else if (c.key_points.some(contains)) {
    matchField = "key_points";
    snippet = c.key_points.find(contains) ?? c.name;
  } else if (c.tags.some(contains)) {
    matchField = "tag";
    snippet = c.tags.find(contains) ?? c.name;
  } else {
    const hitEntry = Object.entries(c.properties).find(
      ([key, value]) => contains(key) || contains(String(value)),
    );
    if (hitEntry) {
      matchField = "property";
      snippet = `${hitEntry[0]}: ${String(hitEntry[1])}`;
    }
  }

  return {
    id: c.id,
    name: c.name,
    aliases: c.aliases,
    certification: c.certification,
    summary: c.summary,
    snippet,
    match_field: matchField,
    note_path: c.note_path,
    // v2.0 M18（R18 / 剧本 21 ②）：已确认概念用既有归属（created_by_user_id）作消歧锚点 id
    owner_user_id: c.created_by_user_id ?? null,
  };
}

export function matchConceptIdsByFts(
  engine: SqliteIndexEngine,
  rawQuery: string,
  limit: number,
  offset = 0,
): string[] {
  const matchExpr = buildFtsMatchExpression(rawQuery);
  if (!matchExpr || limit <= 0) {
    return [];
  }
  return engine.matchConceptIds(matchExpr, limit, Math.max(0, offset));
}

export function matchDocumentIdsByFts(
  engine: SqliteIndexEngine,
  rawQuery: string,
  limit: number,
  offset = 0,
): string[] {
  const matchExpr = buildDocumentFtsMatchExpression(rawQuery);
  if (!matchExpr || limit <= 0) {
    return [];
  }
  return engine.matchDocumentIds(matchExpr, limit, Math.max(0, offset));
}

export function searchReadModel(
  source: SearchableStore,
  engine: SqliteIndexEngine,
  query: SearchQuery,
  snippetSanitizer?: (text: string) => string,
  actor?: ActorFilter,
): SearchResponse {
  const matchExpr = buildFtsMatchExpression(query.q);
  if (!matchExpr) {
    return { concepts: [], documents: [] };
  }
  const glossary = source.getOntology?.().alias_glossary ?? [];
  const expandedQueries = expandQueryWithAliases(query.q, glossary, source.conceptsById).map(
    (e) => e.query,
  );
  const queryVariants = [query.q, ...expandedQueries];
  const limit = query.limit;

  // 1) Disk concepts via FTS5 recall (default invariant: lifecycle='active' only).
  const concepts: SearchConceptHit[] = [];
  const seenConceptIds = new Set<string>();
  for (const variantQ of queryVariants) {
    const variantExpr = buildFtsMatchExpression(variantQ);
    if (!variantExpr) continue;
    for (const conceptId of engine.matchConceptIds(variantExpr, limit)) {
      if (concepts.length >= limit) {
        break;
      }
      if (seenConceptIds.has(conceptId)) {
        continue;
      }
      const record = source.conceptsById.get(conceptId);
      if (!record || record.concept.lifecycle !== "active") {
        continue;
      }
      seenConceptIds.add(conceptId);
      concepts.push(conceptHitFromRecord(record, variantQ));
    }
    if (concepts.length >= limit) break;
  }

  // 2) Pending candidates (in-memory derived buffer) join by name; merged with disk hits.
  const isVisibleDocShortName = createVisibleDocShortNamePredicate(
    source.documentsById,
    source.getOntology?.().ignore_paths ?? [],
    actor,
  );
  const variantLowers = queryVariants.map((v) => v.trim().toLowerCase()).filter(Boolean);
  for (const pending of source.pendingConcepts.values()) {
    if (concepts.length >= limit) {
      break;
    }
    if (!canActorSeeAuthor(actor, pending.owner_user_id)) {
      continue;
    }
    if (isHiddenWikilinkPending(pending, isVisibleDocShortName)) {
      continue;
    }
    const nameLower = pending.name.toLowerCase();
    if (!variantLowers.some((qLower) => nameLower.includes(qLower))) {
      continue;
    }
    concepts.push({
      id: pending.pending_key,
      pending_key: pending.pending_key,
      name: pending.name,
      aliases: [],
      certification: "pending",
      summary: "",
      snippet: pending.name,
      match_field: "name",
      note_path: "",
      // v2.0 M18（R18 / 剧本 21 ②）：候选命中带归属作者 id，供前端联表消歧展示
      owner_user_id: pending.owner_user_id ?? null,
    });
  }

  // 3) Documents via FTS5 recall (fts_documents only holds mounted & non-blacklisted rows).
  const documents: SearchDocumentHit[] = [];
  const seenDocIds = new Set<string>();
  const docRecallLimit = actor ? Math.max(limit * 4, 50) : limit;
  for (const variantQ of queryVariants) {
    const variantExpr = buildDocumentFtsMatchExpression(variantQ);
    if (!variantExpr) continue;
    const variantTokens = tokenizeQuery(variantQ);
    for (const row of engine.matchDocuments(variantExpr, docRecallLimit)) {
      if (documents.length >= limit) {
        break;
      }
      if (seenDocIds.has(row.document_id)) {
        continue;
      }
      const runtimeDoc = source.documentsById.get(row.document_id);
      if (!runtimeDoc || !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
        continue;
      }
      if (
        !matchesExactQueryTokens(
          buildDocumentExactHaystack(
            runtimeDoc.document.title,
            runtimeDoc.document.relative_path,
            runtimeDoc.content_markdown,
          ),
          variantQ,
        )
      ) {
        continue;
      }
      seenDocIds.add(row.document_id);
      documents.push(buildDocumentSearchHit(runtimeDoc, variantQ, variantTokens, snippetSanitizer));
    }
    if (documents.length >= limit) break;
  }

  return {
    concepts: concepts.slice(0, limit),
    documents: documents.slice(0, limit),
  };
}
