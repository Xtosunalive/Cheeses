import type { SearchHomeHintsResponse, SearchQuery, SearchResponse } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { buildDocumentFtsMatchExpression, matchesExactQueryTokens } from "../../core/sqlite-fts.js";
import { paginateConceptSearch } from "./concept-page.js";
import { paginateDocumentSearch } from "./document-page.js";
import { deriveSearchHomeHints } from "./home-hints-pure.js";

const MAX_HOME_HINTS = 3;
const HOME_HINTS_VERIFY_BATCH = 25;
const MAX_HOME_HINTS_SAMPLE_DOCS = 30;
const MAX_HOME_HINTS_DOC_LINES = 12;
const MAX_HOME_HINTS_DOC_CHARS = 1200;

function topLevelDir(relativePath: string): string {
  const normalized = relativePath
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");
  const slashIdx = normalized.indexOf("/");
  return slashIdx > 0 ? normalized.slice(0, slashIdx) : "";
}

function sliceHomeHintMarkdown(markdown: string | undefined): string | undefined {
  if (markdown === undefined) return undefined;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let nonEmptyCount = 0;
  for (const line of lines) {
    kept.push(line);
    if (line.trim().length > 0) {
      nonEmptyCount += 1;
      if (nonEmptyCount >= MAX_HOME_HINTS_DOC_LINES) break;
    }
  }
  const joined = kept.join("\n");
  return joined.length > MAX_HOME_HINTS_DOC_CHARS
    ? joined.slice(0, MAX_HOME_HINTS_DOC_CHARS)
    : joined;
}

function roundRobinSampleDocs<T extends { document: { relative_path: string } }>(
  docs: readonly T[],
  limit: number,
): T[] {
  const sorted = [...docs].sort((a, b) =>
    a.document.relative_path.localeCompare(b.document.relative_path),
  );
  const byDir = new Map<string, T[]>();
  for (const rec of sorted) {
    const dir = topLevelDir(rec.document.relative_path);
    const bucket = byDir.get(dir);
    if (bucket) {
      bucket.push(rec);
    } else {
      byDir.set(dir, [rec]);
    }
  }
  const sampled: T[] = [];
  const buckets = [...byDir.values()];
  let round = 0;
  while (sampled.length < limit) {
    let added = false;
    for (const bucket of buckets) {
      if (round < bucket.length) {
        sampled.push(bucket[round]!);
        added = true;
        if (sampled.length >= limit) break;
      }
    }
    if (!added) break;
    round += 1;
  }
  return sampled;
}

/**
 * Query-side facade for read-only search queries (contract 07 §2.2 / M35):
 * - `search`: 编排快捷聚合短列表（scope="all"）与工作台文档/概念独立续读（scope="documents"|"concepts"）。
 * - `getHomeHints`: 提取经可见性与排除目录过滤后的首屏示例搜索词（AC-R21-09）。
 */
export class SearchService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly getLibraryId: () => string = () => "default",
    private readonly snippetSanitizer?: (text: string) => string,
  ) {}

  getHomeHints(actor?: ActorFilter): SearchHomeHintsResponse {
    const ignorePaths = this.store.getOntology().ignore_paths ?? [];
    const visibleDocs = this.store
      .listDocuments()
      .filter(
        (rec) =>
          !rec.document.excluded_by_blacklist &&
          !isBlacklistedRelPath(rec.document.relative_path, ignorePaths) &&
          rec.document.mount_status !== "unmounted" &&
          canActorSeeAuthor(actor, rec.document.author_user_id),
      );
    if (visibleDocs.length === 0) {
      return { sample_terms: [] };
    }

    const sanitize = this.snippetSanitizer;
    const sampledDocs = roundRobinSampleDocs(visibleDocs, MAX_HOME_HINTS_SAMPLE_DOCS);
    const sanitizedDocs = sampledDocs.map((rec) => {
      const sliced = sliceHomeHintMarkdown(rec.content_markdown);
      return {
        title: sanitize ? sanitize(rec.document.title) : rec.document.title,
        relative_path: rec.document.relative_path,
        content_markdown: sliced !== undefined && sanitize ? sanitize(sliced) : sliced,
      };
    });

    const candidateLimit = Math.max(MAX_HOME_HINTS, Math.min(sanitizedDocs.length * 2, 12));
    const derived = deriveSearchHomeHints(sanitizedDocs, candidateLimit);
    const visibleById = new Map(visibleDocs.map((rec) => [rec.document.id, rec]));
    const passagesEngine = this.store.passages;

    const hitsVisiblePassage = (query: string): boolean => {
      if (sanitize && sanitize(query) !== query) {
        return false;
      }
      if (passagesEngine) {
        const matchExpr = buildDocumentFtsMatchExpression(query);
        if (!matchExpr) return false;
        let checked = 0;
        for (const row of passagesEngine.iterateFts(matchExpr)) {
          checked += 1;
          if (checked > HOME_HINTS_VERIFY_BATCH) break;
          const doc = visibleById.get(row.document_id);
          if (!doc) continue;
          const haystack = `${row.heading_path.join(" ")} ${doc.content_markdown ?? ""}`;
          if (matchesExactQueryTokens(haystack, query)) {
            return true;
          }
        }
        return false;
      }
      const norm = query.toLowerCase();
      return visibleDocs.some(
        (rec) =>
          (rec.content_markdown ?? "").toLowerCase().includes(norm) ||
          rec.document.title.toLowerCase().includes(norm),
      );
    };

    const verified = derived.sample_terms
      .filter((item) => hitsVisiblePassage(item.query))
      .map((item) => ({
        ...item,
        dir_label: sanitize ? sanitize(item.dir_label) : item.dir_label,
      }));
    return { sample_terms: verified.slice(0, MAX_HOME_HINTS) };
  }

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
}
