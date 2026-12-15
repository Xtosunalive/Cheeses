import type { PassageSearchQuery } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import type { PassageFtsHitRow } from "../../src/core/sqlite-passage-ops.js";
import { recallAndMergePassages } from "../../src/domains/passages/passage-recall.js";
import { parsePassageQuery } from "../../src/domains/passages/query-terms.js";

function makeDoc(id: string, content: string): RuntimeDocument {
  return {
    document: {
      id,
      source_root: "notes",
      relative_path: `${id}.md`,
      title: id,
      content_hash: "hash",
      acknowledged_hash: "hash",
      status: "synced",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-01-01T00:00:00Z",
      acknowledged_at: "2026-01-01T00:00:00Z",
      author_user_id: null,
    },
    content_markdown: content,
    wikilinks: [],
  };
}

function makeHit(passageId: string, docId: string, bm25: number): PassageFtsHitRow {
  return {
    passage_id: passageId,
    document_id: docId,
    heading_path: [],
    passage_kind: "prose",
    block_id: null,
    start_line: 1,
    end_line: 1,
    char_count: 20,
    passage_hash: "ph",
    anchors: {
      tags: [],
      codes: [],
      versions: [],
      wikilinks: [],
      project_scope: null,
    },
    event_date: "2026-04-01",
    ordinal: 0,
    bm25_rank: bm25,
  };
}

describe("domains/passages/passage-recall（无数据库纯单测）", () => {
  it("去重 strict/relaxed 候选并按得分排序返回总数", async () => {
    const docs = new Map<string, RuntimeDocument>([
      ["d1", makeDoc("d1", "排练厅打了两张票")],
      ["d2", makeDoc("d2", "排练厅复查记录")],
    ]);
    const hit1 = makeHit("p1", "d1", -2);
    const hit2 = makeHit("p2", "d2", -1);
    const query: PassageSearchQuery = { q: "排练厅", limit: 10, tutorial_mode: false };
    const parsed = parsePassageQuery(query.q, query.tutorial_mode);

    const result = await recallAndMergePassages({
      documentsById: docs,
      aliasGlossary: [],
      passagesEngine: {
        iterateFts: (expr) => (expr === parsed.strictExpr ? [hit1] : [hit1, hit2]),
        getById: () => null,
      },
      query,
      parsed,
      pageEnd: 10,
      hasActiveLinkForRow: () => false,
    });

    expect(result.total).toBe(2);
    expect(result.scored.map((s) => s.record.passage_id)).toEqual(["p1", "p2"]);
  });
});
