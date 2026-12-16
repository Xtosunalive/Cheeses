import { describe, expect, it } from "vitest";
import { extractDocumentLinks } from "../../src/domains/documents/document-link-extract.js";

describe("document-link-extract (M36 / VAL-18)", () => {
  it("extracts wikilinks (plain, alias, heading, block) and local relative markdown links", () => {
    const md = [
      "---",
      "title: 现场记录",
      "tags: [ops]",
      "---",
      "# 现场记录",
      "",
      "先看 [[回滚检查单|检查单]]，再看 [[回滚检查单#执行步骤]] 与 [[回滚检查单#^step-2]]。",
      "本地相对链接：[排障指南](./guides/%E6%8E%92%E9%9A%9C.md#核心指标) 和 [上级笔记](../shared/note.md#^b1)。",
    ].join("\n");

    const res = extractDocumentLinks(md);
    expect(res.links).toHaveLength(5);

    expect(res.links[0]).toMatchObject({
      link_kind: "wikilink",
      line: 7,
      raw_target: "回滚检查单",
      target_path: "回滚检查单",
      display_text: "检查单",
      subpath_kind: null,
      subpath: null,
    });
    expect(res.links[1]).toMatchObject({
      link_kind: "wikilink",
      line: 7,
      target_path: "回滚检查单",
      subpath_kind: "heading",
      subpath: "执行步骤",
    });
    expect(res.links[2]).toMatchObject({
      link_kind: "wikilink",
      line: 7,
      target_path: "回滚检查单",
      subpath_kind: "block",
      subpath: "step-2",
    });
    // 同一行多个链接的列号与偏移必须严格递增且互不相同
    expect(res.links[0]!.offset).toBeLessThan(res.links[1]!.offset);
    expect(res.links[1]!.offset).toBeLessThan(res.links[2]!.offset);
    expect(res.links[0]!.column).toBeLessThan(res.links[1]!.column);

    expect(res.links[3]).toMatchObject({
      link_kind: "markdown",
      line: 8,
      target_path: "./guides/排障.md",
      display_text: "排障指南",
      subpath_kind: "heading",
      subpath: "核心指标",
    });
    expect(res.links[4]).toMatchObject({
      link_kind: "markdown",
      line: 8,
      target_path: "../shared/note.md",
      display_text: "上级笔记",
      subpath_kind: "block",
      subpath: "b1",
    });
  });

  it("ignores fenced code blocks, inline code, embeds, external URLs, and self-anchors", () => {
    const md = [
      "# 正文",
      "",
      "行内代码 `[[假双链]]` 和 `[假链接](./fake.md)` 不算。",
      "外链 [官网](https://example.com/a.md) 与 [邮件](mailto:a@b.com) 与 [锚点](#正文) 不算。",
      "嵌入图片 ![[diagram.png]] 不算。",
      "",
      "```markdown",
      "[[代码块双链]]",
      "[代码块链接](./code.md)",
      "```",
      "",
      "只有 [[真目标]] 生效。",
    ].join("\n");

    const res = extractDocumentLinks(md);
    expect(res.links).toHaveLength(1);
    expect(res.links[0]).toMatchObject({
      link_kind: "wikilink",
      line: 12,
      target_path: "真目标",
    });
  });

  it("computes accurate CRLF line numbers and indexes headings and block IDs", () => {
    const md = [
      "---",
      "date: 2026-12-10",
      "---",
      "# 总标题",
      "",
      "## 执行步骤",
      "",
      "第一步检查水位。 ^step-1",
      "",
      "参考 [[目标文档]]。",
    ].join("\r\n");

    const res = extractDocumentLinks(md);
    expect(res.subpaths.headings.get("总标题")).toBe(4);
    expect(res.subpaths.headings.get("执行步骤")).toBe(6);
    expect(res.subpaths.blocks.get("step-1")).toBe(8);
    expect(res.links).toHaveLength(1);
    expect(res.links[0]?.line).toBe(10);
  });
});
