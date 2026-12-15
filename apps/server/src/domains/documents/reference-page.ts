import { createHash } from "node:crypto";
import path from "node:path";
import {
  type DocumentReferenceGroup,
  type DocumentReferenceOccurrence,
  type DocumentReferencesDirection,
  type DocumentReferencesResponse,
  PassageCursorPayloadSchema,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import type { IndexedDocumentLink } from "./document-link-index.js";

/**
 * 文档引用按篇分组与游标分页纯逻辑（M36 / VAL-18 / VAL-20）：
 * - 先由调用方完成双端可见性过滤，再按对方文档分组（同篇所有出现保留在同一组内不拆散）；
 * - 独立统计 `document_count`（篇数）与 `occurrence_count`（处数）；
 * - 游标绑定 `library_id`、批次、文档内容版本、读者与方向，不含本机路径。
 */

export function buildReferencesIndexEpoch(input: {
  readonly batchVersion: number;
  readonly ontologyVersion: number;
  readonly lastSyncedAt: string | null;
  readonly docContentHash: string;
  readonly actor?: ActorFilter;
  readonly direction: DocumentReferencesDirection;
}): string {
  const reader =
    input.actor && "user_id" in input.actor
      ? [input.actor.user_id, input.actor.system_role]
      : (input.actor?.kind ?? null);
  const hash = createHash("sha256")
    .update(JSON.stringify([input.batchVersion, input.docContentHash, reader, input.direction]))
    .digest("base64url");
  return `${input.ontologyVersion}:${input.lastSyncedAt ?? ""}:${hash}`;
}

function encodeReferencesCursor(payload: {
  readonly library_id: string;
  readonly index_epoch: string;
  readonly offset: number;
}): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function resolveReferencesCursorOffset(
  cursor: string | undefined,
  libraryId: string,
  indexEpoch: string,
): { readonly ok: true; readonly offset: number } | { readonly ok: false } {
  if (!cursor) return { ok: true, offset: 0 };
  try {
    const parsed = PassageCursorPayloadSchema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    if (!parsed.success) return { ok: false };
    if (parsed.data.library_id !== libraryId || parsed.data.index_epoch !== indexEpoch) {
      return { ok: false };
    }
    return { ok: true, offset: parsed.data.offset };
  } catch {
    return { ok: false };
  }
}

export function paginateVisibleReferenceGroups(input: {
  readonly documentId: string;
  readonly direction: DocumentReferencesDirection;
  readonly visiblePairs: ReadonlyArray<{
    readonly link: IndexedDocumentLink;
    readonly peerDoc: RuntimeDocument;
  }>;
  readonly limit: number;
  readonly offset: number;
  readonly libraryId: string;
  readonly indexEpoch: string;
}): DocumentReferencesResponse {
  const { documentId, direction, visiblePairs, limit, offset, libraryId, indexEpoch } = input;
  const groupsByPeerId = new Map<
    string,
    {
      readonly peerDoc: RuntimeDocument;
      readonly occurrences: DocumentReferenceOccurrence[];
    }
  >();

  for (const { link, peerDoc } of visiblePairs) {
    const peerId = peerDoc.document.id;
    let bucket = groupsByPeerId.get(peerId);
    if (!bucket) {
      bucket = { peerDoc, occurrences: [] };
      groupsByPeerId.set(peerId, bucket);
    }
    bucket.occurrences.push({
      link_kind: link.link_kind,
      source_line: link.source_line,
      source_column: link.source_column,
      source_offset: link.source_offset,
      raw_target: link.raw_target,
      display_text: link.display_text,
      excerpt: link.excerpt,
      subpath_kind: link.subpath_kind,
      subpath: link.subpath,
      target_line: link.target_line,
      target_subpath_missing: link.target_subpath_missing,
    });
  }

  const allGroups: DocumentReferenceGroup[] = [];
  let occurrenceCount = 0;
  for (const { peerDoc, occurrences } of groupsByPeerId.values()) {
    occurrences.sort(
      (a, b) =>
        a.source_line - b.source_line ||
        a.source_column - b.source_column ||
        a.source_offset - b.source_offset,
    );
    occurrenceCount += occurrences.length;
    const rel = peerDoc.document.relative_path;
    const dir = path.posix.dirname(rel.replace(/\\/g, "/"));
    allGroups.push({
      document_id: peerDoc.document.id,
      relative_path: rel,
      title: peerDoc.document.title,
      dir_path: dir === "." ? "" : dir,
      author_user_id: peerDoc.document.author_user_id ?? null,
      occurrences,
    });
  }

  allGroups.sort(
    (a, b) =>
      a.relative_path.localeCompare(b.relative_path) || a.document_id.localeCompare(b.document_id),
  );

  const pageItems = allGroups.slice(offset, offset + limit);
  const nextOffset = offset + pageItems.length;
  const nextCursor =
    nextOffset < allGroups.length
      ? encodeReferencesCursor({
          library_id: libraryId,
          index_epoch: indexEpoch,
          offset: nextOffset,
        })
      : null;

  return {
    document_id: documentId,
    direction,
    document_count: allGroups.length,
    occurrence_count: occurrenceCount,
    items: pageItems,
    next_cursor: nextCursor,
  };
}
