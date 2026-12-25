import { describe, expect, it } from "vitest";
import {
  parseCalloutHeader,
  parseRichMarkdownBlocks,
  sanitizeMarkdownUrl,
} from "../src/features/sources/rich-markdown-pure";

describe("sanitizeMarkdownUrl", () => {
  it("allows http, https, mailto, and safe relative or hash URLs", () => {
    expect(sanitizeMarkdownUrl("https://example.com/path?a=1#h")).toBe(
      "https://example.com/path?a=1#h",
    );
    expect(sanitizeMarkdownUrl("  http://localhost:3000/test  ")).toBe(
      "http://localhost:3000/test",
    );
    expect(sanitizeMarkdownUrl("MAILTO:user@example.com")).toBe("MAILTO:user@example.com");
    expect(sanitizeMarkdownUrl("./docs/note.md")).toBe("./docs/note.md");
    expect(sanitizeMarkdownUrl("../parent.md")).toBe("../parent.md");
    expect(sanitizeMarkdownUrl("/root/path")).toBe("/root/path");
    expect(sanitizeMarkdownUrl("#section-1")).toBe("#section-1");
    expect(sanitizeMarkdownUrl("plain/path.md?x=1:2")).toBe("plain/path.md?x=1:2");
  });

  it("blocks dangerous or obfuscated schemes and control characters", () => {
    expect(sanitizeMarkdownUrl("")).toBeNull();
    expect(sanitizeMarkdownUrl("   ")).toBeNull();
    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("JAVASCRIPT:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("  javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("java\tscript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("java script:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeMarkdownUrl("blob:https://example.com/123")).toBeNull();
    expect(sanitizeMarkdownUrl("https://example.com/\u0000bad")).toBeNull();
  });
});

describe("parseCalloutHeader", () => {
  it("parses Obsidian callout types, tones, fold markers, and custom titles", () => {
    expect(parseCalloutHeader("[!note]")).toEqual({
      calloutType: "note",
      tone: "info",
      title: "Note",
    });
    expect(parseCalloutHeader("[!WARNING]+ Watch out")).toEqual({
      calloutType: "warning",
      tone: "warning",
      title: "Warning · Watch out",
    });
    expect(parseCalloutHeader("[!tip]- Helpful hint")).toEqual({
      calloutType: "tip",
      tone: "success",
      title: "Tip · Helpful hint",
    });
    expect(parseCalloutHeader("[!danger] Critical")).toEqual({
      calloutType: "danger",
      tone: "error",
      title: "Danger · Critical",
    });
    expect(parseCalloutHeader("[!custom] Custom fallback")).toEqual({
      calloutType: "custom",
      tone: "info",
      title: "Custom · Custom fallback",
    });
    expect(parseCalloutHeader("not a callout")).toBeNull();
  });
});

describe("parseRichMarkdownBlocks", () => {
  it("parses headings 1-6 and paragraphs with multi-line soft break lineNo", () => {
    const md = [
      "# H1",
      "## H2",
      "### H3",
      "#### H4",
      "##### H5",
      "###### H6",
      "",
      "Line one",
      "Line two",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks.slice(0, 6).map((b) => (b.kind === "heading" ? b.depth : 0))).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);

    const para = blocks[6];
    expect(para).toEqual({
      kind: "paragraph",
      startLine: 8,
      endLine: 9,
      children: [
        { kind: "text", value: "Line one", lineNo: 8, columnOffset: 0 },
        { kind: "break", lineNo: 9 },
        { kind: "text", value: "Line two", lineNo: 9, columnOffset: 0 },
      ],
    });
  });

  it("parses blockquotes and Obsidian callouts with and without custom title & multi-line body", () => {
    const md = [
      "> Plain quote",
      "",
      "> [!note]",
      "",
      "> [!warning] Careful",
      "> First body line",
      "> Second body line",
      ">",
      "> Separate paragraph",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks[0]).toMatchObject({
      kind: "blockquote",
      startLine: 1,
      endLine: 1,
    });
    expect(blocks[1]).toEqual({
      kind: "callout",
      calloutType: "note",
      tone: "info",
      title: "Note",
      titleLineNo: 3,
      startLine: 3,
      endLine: 3,
      children: [],
    });
    expect(blocks[2]).toEqual({
      kind: "callout",
      calloutType: "warning",
      tone: "warning",
      title: "Warning · Careful",
      titleLineNo: 5,
      startLine: 5,
      endLine: 9,
      children: [
        {
          kind: "paragraph",
          startLine: 6,
          endLine: 7,
          children: [
            { kind: "text", value: "First body line", lineNo: 6, columnOffset: 0 },
            { kind: "break", lineNo: 7 },
            { kind: "text", value: "Second body line", lineNo: 7, columnOffset: 0 },
          ],
        },
        {
          kind: "paragraph",
          startLine: 9,
          endLine: 9,
          children: [{ kind: "text", value: "Separate paragraph", lineNo: 9, columnOffset: 2 }],
        },
      ],
    });
  });

  it("parses GFM tables with align and row line numbers", () => {
    const md = [
      "| Left | Center | Right | Default |",
      "| :--- | :---: | ---: | --- |",
      "| a | b | c | d |",
      "| e | f | g | h |",
    ].join("\n");

    const [table] = parseRichMarkdownBlocks(md);
    expect(table).toMatchObject({
      kind: "table",
      startLine: 1,
      endLine: 4,
      align: ["left", "center", "right", null],
      header: { lineNo: 1 },
    });
    if (table?.kind === "table") {
      expect(table.rows.map((r) => r.lineNo)).toEqual([3, 4]);
    }
  });

  it("parses unordered, ordered, task lists, fenced code blocks, and thematic breaks", () => {
    const md = [
      "- [x] Done",
      "- [ ] Todo",
      "",
      "3. Third",
      "4. Fourth",
      "",
      "```ts",
      "const x = 1;",
      "const y = 2;",
      "```",
      "",
      "---",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks[0]).toMatchObject({
      kind: "list",
      ordered: false,
      start: 1,
      items: [
        { startLine: 1, endLine: 1, checked: true },
        { startLine: 2, endLine: 2, checked: false },
      ],
    });
    expect(blocks[1]).toMatchObject({
      kind: "list",
      ordered: true,
      start: 3,
      items: [
        { startLine: 4, endLine: 4, checked: null },
        { startLine: 5, endLine: 5, checked: null },
      ],
    });
    expect(blocks[2]).toEqual({
      kind: "code",
      lang: "ts",
      startLine: 7,
      endLine: 10,
      lines: [
        { lineNo: 8, text: "const x = 1;" },
        { lineNo: 9, text: "const y = 2;" },
      ],
    });
    expect(blocks[3]).toEqual({
      kind: "thematicBreak",
      startLine: 12,
      endLine: 12,
    });
  });

  it("shifts all line numbers by lineOffset for hidden YAML frontmatter", () => {
    const md = ["# Title", "", "> [!tip] Idea", "> Body"].join("\n");
    const blocks = parseRichMarkdownBlocks(md, 5);
    expect(blocks[0]).toMatchObject({ kind: "heading", startLine: 6, endLine: 6 });
    expect(blocks[1]).toMatchObject({
      kind: "callout",
      titleLineNo: 8,
      startLine: 8,
      endLine: 9,
    });
  });

  it("degrades raw HTML safely and preserves inline nodes and wikilinks", () => {
    const md = [
      "<script>alert(1)</script>",
      "",
      "Inline <img src=x onerror=alert(1)> **bold** *em* ~~del~~ `code` [[Wiki Page|Alias]] [ok](https://example.com) [bad](javascript:alert(1)) ![img](data:text/html,x)",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks[0]).toEqual({
      kind: "paragraph",
      startLine: 1,
      endLine: 1,
      children: [
        {
          kind: "text",
          value: "<script>alert(1)</script>",
          lineNo: 1,
          columnOffset: 0,
        },
      ],
    });

    const p = blocks[1];
    expect(p?.kind).toBe("paragraph");
    if (p?.kind === "paragraph") {
      expect(
        p.children.some(
          (n) => n.kind === "text" && n.value.includes("<img src=x onerror=alert(1)>"),
        ),
      ).toBe(true);
      expect(p.children.some((n) => n.kind === "strong")).toBe(true);
      expect(p.children.some((n) => n.kind === "emphasis")).toBe(true);
      expect(p.children.some((n) => n.kind === "delete")).toBe(true);
      expect(p.children.some((n) => n.kind === "inlineCode" && n.value === "code")).toBe(true);
      expect(
        p.children.some((n) => n.kind === "text" && n.value.includes("[[Wiki Page|Alias]]")),
      ).toBe(true);
      expect(
        p.children.some(
          (n) =>
            n.kind === "link" &&
            n.url === "https://example.com" &&
            n.safeUrl === "https://example.com",
        ),
      ).toBe(true);
      expect(
        p.children.some(
          (n) => n.kind === "link" && n.url === "javascript:alert(1)" && n.safeUrl === null,
        ),
      ).toBe(true);
      expect(
        p.children.some(
          (n) => n.kind === "image" && n.url === "data:text/html,x" && n.safeUrl === null,
        ),
      ).toBe(true);
    }
  });

  it("resolves reference-style links/images and parses GFM footnotes without silent drops", () => {
    const md = [
      "参见 [架构手册][doc-ref]、![拓扑图][img-ref]、![缺失图][missing-ref] 与说明[^1]。",
      "",
      "[doc-ref]: https://example.com/arch",
      "[img-ref]: https://example.com/topo.png",
      "",
      "[^1]: 脚注详细说明。",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "footnoteDefinition"]);
    const p = blocks[0];
    if (p?.kind === "paragraph") {
      expect(
        p.children.some((n) => n.kind === "link" && n.safeUrl === "https://example.com/arch"),
      ).toBe(true);
      expect(
        p.children.some(
          (n) =>
            n.kind === "image" &&
            n.safeUrl === "https://example.com/topo.png" &&
            n.alt === "拓扑图",
        ),
      ).toBe(true);
      expect(p.children.some((n) => n.kind === "text" && n.value.includes("![缺失图]"))).toBe(true);
      expect(p.children.some((n) => n.kind === "footnoteReference" && n.label === "1")).toBe(true);
    }
    const fn = blocks[1];
    expect(fn).toMatchObject({ kind: "footnoteDefinition", label: "1", startLine: 6 });
  });
});
