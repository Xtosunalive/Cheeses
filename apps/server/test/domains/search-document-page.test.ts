import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import { paginateDocumentSearch } from "../../src/domains/search/document-page.js";

function makeDoc(
  id: string,
  relPath: string,
  title: string,
  authorUserId: string | null,
): RuntimeDocument {
  return {
    document: {
      id,
      source_root: "notes",
      relative_path: relPath,
      title,
      content_hash: `h-${id}`,
      acknowledged_hash: `h-${id}`,
      status: "synced",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-04-01T00:00:00Z",
      acknowledged_at: "2026-04-01T00:00:00Z",
      author_user_id: authorUserId,
    },
    content_markdown: `记录 ${title}`,
    wikilinks: [],
  };
}

describe("domains/search/document-page（无数据库纯单测）", () => {
  it("前批含大量不可见文档时，后续可见文档仍可完整分页且不泄露总数", () => {
    const docs = new Map<string, RuntimeDocument>();
    const ftsOrder: string[] = [];
    for (let i = 0; i < 120; i++) {
      const id = `hidden-${String(i).padStart(3, "0")}`;
      docs.set(id, makeDoc(id, `other/${id}.md`, `记录 ${id}`, "user-other"));
      ftsOrder.push(id);
    }
    for (let i = 0; i < 3; i++) {
      const id = `mine-${i}`;
      docs.set(id, makeDoc(id, `mine/${id}.md`, `记录 ${id}`, "user-alice"));
      ftsOrder.push(id);
    }

    const store = {
      documentsById: docs,
      getMeta: () => ({ currentOntologyVersion: 1, lastSyncedAt: "2026-04-01T00:00:00Z" }),
      getOntology: () => ({ alias_glossary: [] }),
      matchDocumentIdsFts: (_q: string, limit: number, offset = 0) =>
        ftsOrder.slice(offset, offset + limit),
    };
    const alice = { user_id: "user-alice", system_role: "contributor" as const };

    const p1 = paginateDocumentSearch({
      store,
      q: "记录",
      limit: 2,
      libraryId: "lib-1",
      actor: alice,
    });
    expect(p1.total).toBe(3);
    expect(p1.items.map((x) => x.id)).toEqual(["mine-0", "mine-1"]);
    expect(p1.next_cursor).toBeTruthy();

    const p2 = paginateDocumentSearch({
      store,
      q: "记录",
      limit: 2,
      cursor: p1.next_cursor ?? undefined,
      libraryId: "lib-1",
      actor: alice,
    });
    expect(p2.total).toBe(3);
    expect(p2.items.map((x) => x.id)).toEqual(["mine-2"]);
    expect(p2.next_cursor).toBeNull();

    // 切库后旧游标失效
    const stale = paginateDocumentSearch({
      store,
      q: "记录",
      limit: 2,
      cursor: p1.next_cursor ?? undefined,
      libraryId: "lib-2",
      actor: alice,
    });
    expect(stale.cursor_invalidated).toBe(true);
    expect(stale.items).toEqual([]);
  });
});
