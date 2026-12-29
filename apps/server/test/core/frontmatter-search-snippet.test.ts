import { describe, expect, it } from "vitest";
import { locateInOriginalText } from "../../src/core/sqlite-fts.js";

describe("document search frontmatter snippets", () => {
  it("does not expose YAML frontmatter as the result snippet", () => {
    const markdown = [
      "---",
      "title: Kafka 实践",
      "tags: [kafka]",
      "---",
      "# 部署手册",
      "Kafka 使用三副本部署。",
    ].join("\n");

    const hit = locateInOriginalText(markdown, "Kafka", ["kafka"]);

    expect(hit?.line).toBe(6);
    expect(hit?.snippet).toBe("Kafka 使用三副本部署。");
    expect(hit?.snippet).not.toContain("title:");
    expect(hit?.snippet).not.toContain("tags:");
  });

  it("returns no body snippet when only frontmatter matches", () => {
    const markdown = ["---", "title: P18", "---", "# 其它内容"].join("\n");

    const hit = locateInOriginalText(markdown, "title", ["title"]);

    expect(hit).toBeUndefined();
  });
});
