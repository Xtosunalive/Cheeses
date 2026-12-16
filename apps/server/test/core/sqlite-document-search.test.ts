import { describe, expect, it, vi } from "vitest";
import { matchConceptIdsOp, matchDocumentsOp } from "../../src/core/sqlite-document-search.js";

describe("core/sqlite-document-search（无数据库纯单测）", () => {
  it("matchConceptIdsOp 过滤坏行并通知重建", () => {
    const onCorrupt = vi.fn();
    const fakeDb = {
      prepare: () => ({
        all: () => [
          { concept_id: "c1" },
          { concept_id: "" },
          { concept_id: 123 },
          { concept_id: "c2" },
        ],
      }),
    };

    const ids = matchConceptIdsOp(fakeDb as never, '"test"', 10, -5, onCorrupt);
    expect(ids).toEqual(["c1", "c2"]);
    expect(onCorrupt).toHaveBeenCalledTimes(1);
  });

  it("matchDocumentsOp 正常返回合法行，遇异常时标记重建并返回空数组", () => {
    const onCorrupt = vi.fn();
    const okDb = {
      prepare: () => ({
        all: () => [
          {
            document_id: "d1",
            source_root: "notes",
            relative_path: "a.md",
            title: "A",
          },
          { document_id: "", source_root: "notes", relative_path: "b.md", title: "B" },
        ],
      }),
    };
    const rows = matchDocumentsOp(okDb as never, '"a"', 5, onCorrupt);
    expect(rows).toEqual([
      { document_id: "d1", source_root: "notes", relative_path: "a.md", title: "A" },
    ]);
    expect(onCorrupt).toHaveBeenCalledTimes(1);

    const brokenDb = {
      prepare: () => {
        throw new Error("sqlite corrupt");
      },
    };
    const onCorrupt2 = vi.fn();
    expect(matchDocumentsOp(brokenDb as never, '"a"', 5, onCorrupt2)).toEqual([]);
    expect(onCorrupt2).toHaveBeenCalledWith("sqlite corrupt");
  });
});
