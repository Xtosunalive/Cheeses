import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import type { IndexedDocumentLink } from "../../src/domains/documents/document-link-index.js";
import {
  buildReferencesIndexEpoch,
  paginateVisibleReferenceGroups,
  resolveReferencesCursorOffset,
} from "../../src/domains/documents/reference-page.js";

function makeRuntimeDoc(id: string, relativePath: string, title: string): RuntimeDocument {
  return {
    document: {
      id,
      relative_path: relativePath,
      title,
      author_user_id: null,
      content_hash: `hash-${id}`,
      acknowledged_hash: `hash-${id}`,
      status: "indexed",
      ingest_error: null,
      updated_at: "2026-12-10T00:00:00Z",
    },
    content: "",
    frontmatter: {},
    sourceTags: [],
    wikilinks: [],
  } as unknown as RuntimeDocument;
}

function makeLink(sourceId: string, targetId: string, line: number): IndexedDocumentLink {
  return {
    source_document_id: sourceId,
    link_kind: "wikilink",
    source_line: line,
    source_column: 1,
    source_offset: line * 10,
    raw_target: "target",
    display_text: null,
    excerpt: `第 ${line} 行摘录`,
    subpath_kind: null,
    subpath: null,
    status: "resolved",
    target_document_id: targetId,
    target_line: null,
    target_subpath_missing: false,
  };
}

describe("reference-page (M36 / VAL-18 / VAL-20)", () => {
  it("groups occurrences by peer document without splitting and paginates whole groups", () => {
    const docA = makeRuntimeDoc("doc-a", "notes/a.md", "文档 A");
    const docB = makeRuntimeDoc("doc-b", "notes/b.md", "文档 B");
    const docC = makeRuntimeDoc("doc-c", "notes/c.md", "文档 C");

    const pairs = [
      { link: makeLink("doc-a", "focus", 10), peerDoc: docA },
      { link: makeLink("doc-a", "focus", 3), peerDoc: docA },
      { link: makeLink("doc-b", "focus", 5), peerDoc: docB },
      { link: makeLink("doc-c", "focus", 8), peerDoc: docC },
    ];

    const epoch = buildReferencesIndexEpoch({
      batchVersion: 1,
      ontologyVersion: 1,
      lastSyncedAt: "2026-12-10T00:00:00Z",
      docContentHash: "focus-hash",
      direction: "incoming",
    });

    const page1 = paginateVisibleReferenceGroups({
      documentId: "focus",
      direction: "incoming",
      visiblePairs: pairs,
      limit: 2,
      offset: 0,
      libraryId: "lib-1",
      indexEpoch: epoch,
    });

    expect(page1.document_count).toBe(3);
    expect(page1.occurrence_count).toBe(4);
    expect(page1.items).toHaveLength(2);
    expect(page1.items[0]?.document_id).toBe("doc-a");
    // 同篇所有出现保持在同一组内并按行号升序
    expect(page1.items[0]?.occurrences.map((o) => o.source_line)).toEqual([3, 10]);
    expect(page1.items[1]?.document_id).toBe("doc-b");
    expect(page1.next_cursor).toBeTruthy();

    const offsetState = resolveReferencesCursorOffset(page1.next_cursor!, "lib-1", epoch);
    expect(offsetState).toEqual({ ok: true, offset: 2 });

    const page2 = paginateVisibleReferenceGroups({
      documentId: "focus",
      direction: "incoming",
      visiblePairs: pairs,
      limit: 2,
      offset: offsetState.ok ? offsetState.offset : 0,
      libraryId: "lib-1",
      indexEpoch: epoch,
    });
    expect(page2.items.map((g) => g.document_id)).toEqual(["doc-c"]);
    expect(page2.next_cursor).toBeNull();
  });

  it("invalidates cursor when library, epoch, reader, or direction changes", () => {
    const epochIncoming = buildReferencesIndexEpoch({
      batchVersion: 1,
      ontologyVersion: 2,
      lastSyncedAt: "2026-12-10T00:00:00Z",
      docContentHash: "h1",
      actor: { user_id: "u1", system_role: "contributor" },
      direction: "incoming",
    });
    const epochOutgoing = buildReferencesIndexEpoch({
      batchVersion: 1,
      ontologyVersion: 2,
      lastSyncedAt: "2026-12-10T00:00:00Z",
      docContentHash: "h1",
      actor: { user_id: "u1", system_role: "contributor" },
      direction: "outgoing",
    });
    const epochOtherUser = buildReferencesIndexEpoch({
      batchVersion: 1,
      ontologyVersion: 2,
      lastSyncedAt: "2026-12-10T00:00:00Z",
      docContentHash: "h1",
      actor: { user_id: "u2", system_role: "contributor" },
      direction: "incoming",
    });

    const page = paginateVisibleReferenceGroups({
      documentId: "focus",
      direction: "incoming",
      visiblePairs: [
        { link: makeLink("a", "focus", 1), peerDoc: makeRuntimeDoc("a", "a.md", "A") },
        { link: makeLink("b", "focus", 1), peerDoc: makeRuntimeDoc("b", "b.md", "B") },
      ],
      limit: 1,
      offset: 0,
      libraryId: "lib-1",
      indexEpoch: epochIncoming,
    });
    const cursor = page.next_cursor!;

    expect(resolveReferencesCursorOffset(cursor, "lib-2", epochIncoming)).toEqual({ ok: false });
    expect(resolveReferencesCursorOffset(cursor, "lib-1", epochOutgoing)).toEqual({ ok: false });
    expect(resolveReferencesCursorOffset(cursor, "lib-1", epochOtherUser)).toEqual({ ok: false });
    expect(resolveReferencesCursorOffset("not-a-valid-cursor", "lib-1", epochIncoming)).toEqual({
      ok: false,
    });
  });
});
