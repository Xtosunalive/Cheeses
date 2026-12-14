import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import type { PassageIndexRow } from "../../src/core/sqlite-passage-ops.js";
import { isDocReadable, matchesPassageFilters } from "../../src/domains/passages/read-gate.js";

function makeDoc(overrides: Partial<RuntimeDocument["document"]> = {}): RuntimeDocument {
  return {
    document: {
      document_id: "doc-1",
      source_root: "/vault",
      relative_path: "notes/a.md",
      title: "A",
      content_hash: "h1",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      author_user_id: "u1",
      updated_at: "2026-12-01T00:00:00Z",
      ...overrides,
    },
    content_markdown: "hello",
    pii_tagged: false,
    wikilinks: [],
  } as unknown as RuntimeDocument;
}

function makeRow(overrides: Partial<PassageIndexRow> = {}): PassageIndexRow {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    ordinal: 0,
    passage_kind: "prose",
    heading_path: [],
    block_id: null,
    start_line: 1,
    end_line: 1,
    char_count: 5,
    passage_hash: "ph1",
    anchors: {
      tags: [],
      codes: [],
      versions: [],
      wikilinks: [],
      project_scope: "alpha",
    },
    event_date: null,
    ...overrides,
  };
}

describe("domains/passages/read-gate (pure)", () => {
  it("rejects missing, unmounted, blacklisted, or cross-author private docs", () => {
    expect(isDocReadable(undefined)).toBe(false);
    expect(isDocReadable(makeDoc({ mount_status: "unmounted" }))).toBe(false);
    expect(isDocReadable(makeDoc({ excluded_by_blacklist: true }))).toBe(false);
    expect(
      isDocReadable(makeDoc({ author_user_id: "u1" }), {
        user_id: "u2",
        system_role: "contributor",
      }),
    ).toBe(false);
    expect(
      isDocReadable(makeDoc({ author_user_id: "u1" }), {
        user_id: "u1",
        system_role: "contributor",
      }),
    ).toBe(true);
  });

  it("filters by normalized project_scope, dir_prefix, and passage_kind", () => {
    const doc = makeDoc({ relative_path: "notes/sub/a.md" });
    const row = makeRow({ passage_kind: "callout" });

    expect(
      matchesPassageFilters(row, doc, {
        project_scope: "Alpha",
        dir_prefix: "notes/sub/",
        passage_kind: "callout",
      }),
    ).toBe(true);
    expect(matchesPassageFilters(row, doc, { project_scope: "beta" })).toBe(false);
    expect(matchesPassageFilters(row, doc, { dir_prefix: "other/" })).toBe(false);
    expect(matchesPassageFilters(row, doc, { passage_kind: "prose" })).toBe(false);
  });
});
