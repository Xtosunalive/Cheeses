import {
  type AliasGlossaryEntry,
  CheesesError,
  type ConceptWakeupResponse,
  type PendingConcept,
  type SearchConceptHit,
  type SearchDocumentHit,
  type SearchQuery,
  type SearchResponse,
  type WakeupSuggestion,
  normalizeTerm,
} from "@cheeses/shared";
import { expandQueryWithAliasGlossary } from "./alias-glossary-expand.js";
import { buildDocumentSearchHit } from "./document-search-hits.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument } from "./read-model.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import {
  buildDocumentExactHaystack,
  buildDocumentFtsMatchExpression,
  buildFtsMatchExpression,
  locateInOriginalText,
  matchesExactQueryTokens,
  tokenizeQuery,
} from "./sqlite-fts.js";

/**
 * ⌘K aggregate search (contract 07 §2.2) and FTS5 reverse wakeup (AC-R4-05), both
 * read-only over the derived index. FTS5 only RECALLS candidate ids; snippets, excerpts
 * and `L{n}` locators are always recomputed from the ORIGINAL text/fields by line scan —
 * never from the segmented FTS content columns.
 */

const WAKEUP_MAX_SUGGESTIONS = 10;
const WAKEUP_FTS_RECALL_LIMIT = 50;

/** Minimal read surface the search/wakeup algorithms need from the store. */
export interface SearchableStore {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly getOntology?: () => { readonly alias_glossary: readonly AliasGlossaryEntry[] };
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
  const expandedQueries = expandQueryWithAliasGlossary(query.q, glossary).map((e) => e.query);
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
  const variantLowers = queryVariants.map((v) => v.trim().toLowerCase()).filter(Boolean);
  for (const pending of source.pendingConcepts.values()) {
    if (concepts.length >= limit) {
      break;
    }
    if (!canActorSeeAuthor(actor, pending.owner_user_id)) {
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

export function wakeupConcept(
  source: SearchableStore,
  engine: SqliteIndexEngine,
  conceptId: string,
  actor?: ActorFilter,
): ConceptWakeupResponse {
  const record = source.conceptsById.get(conceptId);
  if (!record) {
    throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。", {
      remediation: "请刷新概念列表后重试，或先确认该概念存在。",
    });
  }
  const concept = record.concept;

  // Exclude documents already bound via evidence[] ...
  const boundDocumentIds = new Set(concept.evidence.map((ev) => ev.document_id));
  // ... and documents whose wikilinks already point at the concept name/aliases.
  // M4 deterministic approximation of 「未建双链」: a document linking [[name]] or an
  // alias is treated as already associated and never suggested again (M6 adds the
  // per-line evidence-level refinement).
  const linkedTerms = new Set(
    [concept.name, ...concept.aliases]
      .map((term) => normalizeTerm(term))
      .filter((term) => term.length > 0),
  );

  const suggestions: WakeupSuggestion[] = [];
  const seenDocumentIds = new Set<string>();
  const terms = [concept.name, ...concept.aliases].filter((term) => term.trim().length > 0);

  for (const term of terms) {
    if (suggestions.length >= WAKEUP_MAX_SUGGESTIONS) {
      break;
    }
    const matchExpr = buildFtsMatchExpression(term);
    if (!matchExpr) {
      continue;
    }
    const tokens = tokenizeQuery(term);
    for (const row of engine.matchDocuments(matchExpr, WAKEUP_FTS_RECALL_LIMIT)) {
      if (suggestions.length >= WAKEUP_MAX_SUGGESTIONS) {
        break;
      }
      if (seenDocumentIds.has(row.document_id) || boundDocumentIds.has(row.document_id)) {
        continue;
      }
      const runtimeDoc = source.documentsById.get(row.document_id);
      if (!runtimeDoc || !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
        continue;
      }
      const alreadyLinked = runtimeDoc.wikilinks.some((wl) =>
        linkedTerms.has(normalizeTerm(wl.target)),
      );
      if (alreadyLinked) {
        continue;
      }
      const markdown = runtimeDoc.content_markdown ?? "";
      const hit = locateInOriginalText(markdown, term, tokens);
      if (!hit) {
        continue;
      }
      seenDocumentIds.add(row.document_id);
      suggestions.push({
        document_id: row.document_id,
        source_root: row.source_root,
        relative_path: row.relative_path,
        title: row.title,
        locator: `L${hit.line}`,
        excerpt: hit.lineText,
      });
    }
  }

  return {
    concept_id: concept.id,
    name: concept.name,
    suggestions,
  };
}
