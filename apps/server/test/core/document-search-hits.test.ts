import { describe, expect, it } from "vitest";
import { buildDocumentSearchHit, dedupeDocumentHits } from "../../src/core/document-search-hits.js";
import type { RuntimeDocument } from "../../src/core/read-model.js";

function makeDoc(
  overrides: Partial<RuntimeDocument> & { id: string; relPath: string; title: string },
): RuntimeDocument {
  return {
    document: {
      id: overrides.id,
      source_root: "随记",
      relative_path: overrides.relPath,
      title: overrides.title,
      content_hash: "h1",
      acknowledged_hash: "h1",
      status: "synced",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-04-01T00:00:00Z",
      acknowledged_at: "2026-04-01T00:00:00Z",
      author_user_id: null,
    },
    content_markdown: overrides.content_markdown ?? "胶卷已送洗",
    wikilinks: [],
    pii_tagged: overrides.pii_tagged,
  };
}

describe("core/document-search-hits（无数据库纯单测）", () => {
  it("仅文件名命中时回源原始未分词路径且不伪造 locator", () => {
    const doc = makeDoc({
      id: "doc-blue",
      relPath: "随记/蓝色便签.md",
      title: "蓝色便签",
      content_markdown: "胶卷已送洗",
    });

    const hit = buildDocumentSearchHit(doc, "蓝色便签", ["蓝色便签"]);
    expect(hit.relative_path).toBe("随记/蓝色便签.md");
    expect(hit.title).toBe("蓝色便签");
    expect(hit.locator).toBeUndefined();
    expect(hit.snippet).toBe("蓝色便签");
  });

  it("正文命中时给出真实行号并在 pii_tagged 时脱敏摘要", () => {
    const doc = makeDoc({
      id: "doc-pii",
      relPath: "票务/交接清单.md",
      title: "交接清单",
      content_markdown: "第一行\n第二行\n排练厅联系人 a@b.com",
      pii_tagged: true,
    });

    const hit = buildDocumentSearchHit(doc, "排练厅", ["排练厅"], (s) =>
      s.replace("a@b.com", "[已脱敏]"),
    );
    expect(hit.locator).toBe("L3");
    expect(hit.snippet).toContain("[已脱敏]");
    expect(hit.snippet).not.toContain("a@b.com");
  });

  it("dedupeDocumentHits 按文档 ID 稳定去重并保留首次命中", () => {
    const doc = makeDoc({ id: "d1", relPath: "a.md", title: "A" });
    const h1 = buildDocumentSearchHit(doc, "胶卷", ["胶卷"]);
    const h2 = buildDocumentSearchHit(doc, "A", ["A"]);
    expect(dedupeDocumentHits([h1, h2])).toEqual([h1]);
  });
});
