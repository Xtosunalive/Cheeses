import {
  buildSearchRows,
  conceptRow,
  documentRow,
  stepActiveIndex,
} from "@/features/search/search-modal-rows";
import type { SearchResponse } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("search-modal-rows (pure)", () => {
  it("maps certified and pending concept hits to routes and detail lines", () => {
    const certified = conceptRow({
      id: "c-1",
      name: "知识图谱",
      aliases: ["KG", "Graph"],
      summary: "核心概念",
      certification: "certified",
      match_field: "name",
      snippet: "...图谱...",
      note_path: "concepts/kg.md",
      owner_user_id: null,
    });
    expect(certified.route).toEqual({ view: "concept-detail", conceptId: "c-1" });
    expect(certified.detailLine).toBe("别名：KG、Graph");
    expect(certified.snippet).toBe("核心概念");

    const pending = conceptRow({
      id: "c-2",
      pending_key: "pk-2",
      name: "待定术语",
      aliases: [],
      summary: "",
      certification: "pending",
      match_field: "summary",
      snippet: "正文片段",
      note_path: "notes/pending.md",
      owner_user_id: "u-1",
    });
    expect(pending.route).toEqual({ view: "concept-pending", pendingKey: "pk-2" });
    expect(pending.detailLine).toBe("待确认候选");
    expect(pending.authorUserId).toBe("u-1");
  });

  it("maps document hits and extracts numeric line locator", () => {
    const row = documentRow({
      id: "doc-1",
      source_root: "vault",
      title: "部署手册",
      relative_path: "ops/deploy.md",
      locator: "L18",
      snippet: "步骤一",
      author_user_id: "u-2",
    });
    expect(row.route).toEqual({ view: "source-detail", documentId: "doc-1", line: 18 });
    expect(row.detailLine).toBe("ops/deploy.md（L18）");
  });

  it("builds combined rows in concept-then-document order and steps active index cleanly", () => {
    const resp: SearchResponse = {
      concepts: [
        {
          id: "c-1",
          name: "Ops",
          aliases: [],
          summary: "运维",
          certification: "certified",
          match_field: "name",
          snippet: "",
          note_path: "concepts/ops.md",
          owner_user_id: null,
        },
      ],
      documents: [
        {
          id: "d-1",
          source_root: "vault",
          title: "Runbook",
          relative_path: "runbook.md",
          locator: "L1",
          snippet: "ops",
          author_user_id: null,
        },
      ],
    };
    const rows = buildSearchRows(resp);
    expect(rows.map((r) => r.key)).toEqual(["concept-c-1", "document-d-1"]);
    expect(buildSearchRows(null)).toEqual([]);

    expect(stepActiveIndex(0, 0, 1)).toBe(0);
    expect(stepActiveIndex(0, 2, -1)).toBe(1);
    expect(stepActiveIndex(1, 2, 1)).toBe(0);
  });
});
