import { type AliasGlossaryEntry, type SearchDocumentHit, normalizeTerm } from "@cheeses/shared";
import { expandQueryWithAliases } from "../../core/alias-glossary-expand.js";
import { buildDocumentSearchHit } from "../../core/document-search-hits.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument } from "../../core/read-model.js";
import {
  buildDocumentExactHaystack,
  buildDocumentFtsMatchExpression,
  matchesExactQueryTokens,
  tokenizeQuery,
} from "../../core/sqlite-fts.js";
import { buildSearchIndexEpoch, encodeSearchCursor, resolveSearchCursorOffset } from "./cursor.js";

/**
 * 文档类别独立分页查询（M35）：
 * - 通过只读端口分批拉取 FTS5 文档候选，不受固定倍数预取截断；
 * - 权限与挂载/黑名单过滤先于计数与分页；同分/补查按原始路径与 ID 稳定排序；
 * - 仅文件名或路径命中时回源原始路径与标题，不伪造命中行号。
 */
const DOC_FTS_BATCH_SIZE = 100;

export interface DocumentSearchPageStore {
  readonly documentsById: ReadonlyMap<string, RuntimeDocument>;
  readonly conceptsById?: ReadonlyMap<string, RuntimeConcept>;
  getMeta(): { readonly currentOntologyVersion: number; readonly lastSyncedAt: string | null };
  getOntology(): { readonly alias_glossary: readonly AliasGlossaryEntry[] };
  matchDocumentIdsFts?(query: string, limit: number, offset?: number): string[];
}

export interface DocumentSearchPageResult {
  readonly items: SearchDocumentHit[];
  readonly total: number;
  readonly next_cursor: string | null;
  readonly cursor_invalidated?: boolean;
}

function isReadableMountedDoc(
  runtimeDoc: RuntimeDocument | undefined,
  actor?: ActorFilter,
): runtimeDoc is RuntimeDocument {
  if (!runtimeDoc) return false;
  if (runtimeDoc.document.mount_status !== "mounted") return false;
  if (runtimeDoc.document.excluded_by_blacklist) return false;
  return canActorSeeAuthor(actor, runtimeDoc.document.author_user_id);
}

export function paginateDocumentSearch(input: {
  readonly store: DocumentSearchPageStore;
  readonly q: string;
  readonly limit: number;
  readonly cursor?: string;
  readonly libraryId: string;
  readonly actor?: ActorFilter;
  readonly snippetSanitizer?: (text: string) => string;
}): DocumentSearchPageResult {
  const { store, q, limit, cursor, libraryId, actor, snippetSanitizer } = input;
  const meta = store.getMeta();
  const indexEpoch = buildSearchIndexEpoch({
    ontologyVersion: meta.currentOntologyVersion,
    lastSyncedAt: meta.lastSyncedAt,
    actor,
    query: q,
    scope: "documents",
  });
  const cursorState = resolveSearchCursorOffset(cursor, libraryId, indexEpoch);
  if (!cursorState.ok) {
    return { items: [], total: 0, next_cursor: null, cursor_invalidated: true };
  }

  const glossary = store.getOntology().alias_glossary ?? [];
  const expanded = expandQueryWithAliases(q, glossary, store.conceptsById).map(
    (entry) => entry.query,
  );
  const queryVariants = [q, ...expanded];

  const allHits: SearchDocumentHit[] = [];
  const seenDocIds = new Set<string>();

  const pushVisibleDoc = (
    docId: string,
    variantQ: string,
    variantTokens: readonly string[],
  ): void => {
    if (seenDocIds.has(docId)) return;
    const runtimeDoc = store.documentsById.get(docId);
    if (!isReadableMountedDoc(runtimeDoc, actor)) return;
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
      return;
    }
    seenDocIds.add(docId);
    allHits.push(buildDocumentSearchHit(runtimeDoc, variantQ, variantTokens, snippetSanitizer));
  };

  for (const variantQ of queryVariants) {
    const variantTokens = tokenizeQuery(variantQ);
    if (store.matchDocumentIdsFts && buildDocumentFtsMatchExpression(variantQ)) {
      let batchOffset = 0;
      while (true) {
        const batch = store.matchDocumentIdsFts(variantQ, DOC_FTS_BATCH_SIZE, batchOffset);
        for (const docId of batch) {
          pushVisibleDoc(docId, variantQ, variantTokens);
        }
        if (batch.length < DOC_FTS_BATCH_SIZE) break;
        batchOffset += DOC_FTS_BATCH_SIZE;
      }
    }

    // 兜底：仅文件名或路径子串命中（如带特殊符号或短文件名）时按路径+ID 稳定补齐。
    const normQ = normalizeTerm(variantQ);
    if (normQ.length > 0) {
      const pathMatches: RuntimeDocument[] = [];
      for (const runtimeDoc of store.documentsById.values()) {
        if (seenDocIds.has(runtimeDoc.document.id)) continue;
        if (!isReadableMountedDoc(runtimeDoc, actor)) continue;
        const hay = normalizeTerm(
          `${runtimeDoc.document.title} ${runtimeDoc.document.relative_path}`,
        );
        if (hay.includes(normQ)) {
          pathMatches.push(runtimeDoc);
        }
      }
      pathMatches.sort(
        (a, b) =>
          a.document.relative_path.localeCompare(b.document.relative_path) ||
          a.document.id.localeCompare(b.document.id),
      );
      for (const doc of pathMatches) {
        pushVisibleDoc(doc.document.id, variantQ, variantTokens);
      }
    }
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
