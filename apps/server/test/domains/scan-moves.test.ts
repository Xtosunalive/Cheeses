import type { SourceDocumentEntry } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { detectMovedDocuments } from "../../src/domains/documents/scan-moves.js";

function makeEntry(id: string, relPath: string, hash: string): SourceDocumentEntry {
  return {
    id,
    source_root: "notes",
    relative_path: relPath,
    title: id,
    acknowledged_hash: hash,
    ingested_at: "2026-04-01T00:00:00Z",
    acknowledged_at: "2026-04-01T00:00:00Z",
    last_scanned_at: "2026-04-01T00:00:00Z",
    author_user_id: null,
  };
}

describe("domains/documents/scan-moves（无数据库纯单测）", () => {
  it("同哈希跨目录移动与纯改名均保留文档 UUID", () => {
    const missing = [
      makeEntry("doc-1", "a/note.md", "hash-1"),
      makeEntry("doc-2", "b/old-name.md", "hash-2"),
    ];
    const diskFiles = [
      { relPath: "c/note.md", rawMarkdown: "# 移动后", contentHash: "hash-1" },
      { relPath: "b/new-name.md", rawMarkdown: "# 改名后", contentHash: "hash-2" },
    ];
    const result = detectMovedDocuments(missing, diskFiles, new Map(), "2026-04-02T00:00:00Z");

    expect(result.remainingMissingIds).toEqual([]);
    expect(result.autoMovedDocs).toEqual([
      { from_path: "a/note.md", to_path: "c/note.md" },
      { from_path: "b/old-name.md", to_path: "b/new-name.md" },
    ]);
    expect(result.batchUpserts.map((u) => u.entry.id)).toEqual(["doc-1", "doc-2"]);
  });
});
