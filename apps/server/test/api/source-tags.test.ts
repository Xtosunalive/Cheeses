import { describe, expect, it } from "vitest";
import { extractSourceTags } from "../../src/domains/documents/source-tags.js";

describe("extractSourceTags (0.1.6 YAML frontmatter & inline #tag extraction)", () => {
  it("extracts YAML tags and inline #tags while ignoring headings, code blocks, inline code, URLs, and numeric anchors", () => {
    const markdown = [
      "---",
      "title: Kafka 实践笔记",
      "tags:",
      "  - 消息队列",
      "  - '#分布式'",
      "---",
      "# Kafka 实践笔记",
      "## 吞吐调优",
      "本文记录 #架构实践 与 #Kafka/调优 经验，排除 https://example.com/docs#section 与 #123。",
      "行内代码 `#行内假标签` 不应被识别。",
      "```ts",
      "// #代码块假标签 必须跳过",
      "const x = '#still-ignored';",
      "```",
      "末尾补充 #消息队列（重复自动去重）与 #稳定性。",
    ].join("\n");

    expect(extractSourceTags(markdown)).toEqual([
      "消息队列",
      "分布式",
      "架构实践",
      "Kafka/调优",
      "稳定性",
    ]);
  });

  it("handles scalar comma-separated YAML tags and fails soft on invalid YAML frontmatter", () => {
    const scalarMd = "---\ntags: 后端, 架构\n---\n正文 #性能";
    expect(extractSourceTags(scalarMd)).toEqual(["后端", "架构", "性能"]);

    const brokenYamlMd = "---\ntags: [broken\n---\n正文 #容错提取";
    expect(extractSourceTags(brokenYamlMd)).toEqual(["容错提取"]);
  });
});
