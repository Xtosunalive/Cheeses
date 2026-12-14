import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import type { PassageIndexRow } from "../../src/core/sqlite-passage-ops.js";
import { parsePassageQuery } from "../../src/domains/passages/query-terms.js";
import {
  compareScoredPassages,
  hasExactTokenMatch,
  scorePassageCandidate,
  slicePassageContent,
} from "../../src/domains/passages/ranking.js";

function makeDoc(markdown: string, relativePath = "notes/a.md"): RuntimeDocument {
  return {
    document: {
      document_id: "doc-1",
      source_root: "/vault",
      relative_path: relativePath,
      title: "A",
      content_hash: "h1",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      author_user_id: "u1",
      updated_at: "2026-12-01T00:00:00Z",
    },
    content_markdown: markdown,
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
    char_count: 10,
    passage_hash: "ph1",
    anchors: {
      tags: [],
      codes: [],
      versions: [],
      wikilinks: [],
      project_scope: null,
    },
    event_date: null,
    ...overrides,
  };
}

describe("domains/passages/ranking (pure)", () => {
  it("slices passage content by 1-based line range and enforces exact token boundary", () => {
    expect(slicePassageContent("L1\r\nL2\r\nL3", 2, 3)).toBe("L2\nL3");
    expect(hasExactTokenMatch("error p18 in 1.12.5", "p18")).toBe(true);
    expect(hasExactTokenMatch("error p180 in 1.12.50", "p18")).toBe(false);
    expect(hasExactTokenMatch("error p180 in 1.12.50", "1.12.5")).toBe(false);
  });

  it("scores D4 tiers, filters low relaxed coverage, and sorts dated entries before undated", () => {
    const parsed = parsePassageQuery("缓存雪崩", false);
    const doc = makeDoc("缓存雪崩实战处理", "notes/b.md");
    const callout = scorePassageCandidate(
      makeRow({ passage_id: "p-c", passage_kind: "callout", event_date: "2026-10-01" }),
      -1,
      1,
      doc,
      parsed,
    );
    const quote = scorePassageCandidate(
      makeRow({ passage_id: "p-q", passage_kind: "blockquote", event_date: "2026-12-01" }),
      -2,
      1,
      doc,
      parsed,
    );
    const lowCov = scorePassageCandidate(
      makeRow({ passage_id: "p-l" }),
      -1,
      0.4,
      makeDoc("无关文本"),
      parsed,
    );

    expect(lowCov).toBeNull();
    expect(callout).not.toBeNull();
    expect(quote).not.toBeNull();
    expect([quote!, callout!].sort(compareScoredPassages).map((s) => s.record.passage_id)).toEqual([
      "p-c",
      "p-q",
    ]);
  });
});
