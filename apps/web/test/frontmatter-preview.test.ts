import { parseFrontmatterPreview } from "@/features/sources/frontmatter-preview";
import { describe, expect, it } from "vitest";

describe("parseFrontmatterPreview", () => {
  it("parses valid YAML frontmatter with scalars, flow/block lists, and nested objects", () => {
    const md = [
      "---",
      'title: "Kafka 实践"',
      "project: cheeses",
      "tags: [kafka, mq, 'event-driven']",
      "aliases:",
      "  - Apache Kafka",
      "  - 卡夫卡",
      "meta:",
      "  author: Alice",
      "  version: 3.6.0",
      "---",
      "# 正文标题",
      "正文第一行",
    ].join("\n");

    const result = parseFrontmatterPreview(md);
    expect(result.hasFrontmatter).toBe(true);
    expect(result.bodyStartLineOffset).toBe(11);
    expect(result.entries).toEqual([
      { key: "title", kind: "scalar", value: "Kafka 实践" },
      { key: "project", kind: "scalar", value: "cheeses" },
      { key: "tags", kind: "list", items: ["kafka", "mq", "event-driven"] },
      { key: "aliases", kind: "list", items: ["Apache Kafka", "卡夫卡"] },
      {
        key: "meta",
        kind: "object",
        entries: [
          { key: "author", value: "Alice" },
          { key: "version", value: "3.6.0" },
        ],
      },
    ]);
  });

  it("handles CRLF line endings and computes exact bodyStartLineOffset", () => {
    const md = "---\r\ntitle: CRLF Note\r\ntags:\r\n- alpha\r\n- beta\r\n---\r\nBody line";
    const result = parseFrontmatterPreview(md);
    expect(result.hasFrontmatter).toBe(true);
    expect(result.bodyStartLineOffset).toBe(6);
    expect(result.entries).toEqual([
      { key: "title", kind: "scalar", value: "CRLF Note" },
      { key: "tags", kind: "list", items: ["alpha", "beta"] },
    ]);
  });

  it("returns empty result when document has no frontmatter", () => {
    const md = "# 普通文档\n\n---\n\n正文内容";
    expect(parseFrontmatterPreview(md)).toEqual({
      hasFrontmatter: false,
      entries: [],
      bodyStartLineOffset: 0,
    });
  });

  it("falls back cleanly on broken YAML without losing content", () => {
    const cases = [
      "---\ntitle: [unclosed\n---\nBody",
      '---\ntitle: "unclosed quote\n---\nBody',
      "---\nnot a key value line\n---\nBody",
      "---\n\ttitle: tab-indented\n---\nBody",
      "---\ntitle: unclosed fence\n# Body",
    ];
    for (const md of cases) {
      expect(parseFrontmatterPreview(md)).toEqual({
        hasFrontmatter: false,
        entries: [],
        bodyStartLineOffset: 0,
      });
    }
  });
});
