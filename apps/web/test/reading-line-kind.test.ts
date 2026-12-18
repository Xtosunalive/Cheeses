import { classifyReadingLine, classifyReadingLines } from "@/features/sources/reading-line-kind";
import { describe, expect, it } from "vitest";

describe("classifyReadingLine（M41 阅读排版语法分类）", () => {
  it("classifies ATX headings by level and strips the marker with its width", () => {
    const h1 = classifyReadingLine("# 卡兹克的 12 个 Prompt");
    expect(h1.kind).toBe("heading1");
    expect(h1.displayText).toBe("卡兹克的 12 个 Prompt");
    expect(h1.markerWidth).toBe(2);

    const h2 = classifyReadingLine("## Skill 清单");
    expect(h2.kind).toBe("heading2");
    expect(h2.displayText).toBe("Skill 清单");
    expect(h2.markerWidth).toBe(3);

    const h3 = classifyReadingLine("### 调用示例");
    expect(h3.kind).toBe("heading3");
    expect(h3.displayText).toBe("调用示例");
    expect(h3.markerWidth).toBe(4);

    const h6 = classifyReadingLine("###### 深层小节");
    expect(h6.kind).toBe("heading3");
    expect(h6.displayText).toBe("深层小节");
  });

  it("keeps indented or inline hash runs as plain text (never misclassifies body content)", () => {
    const inline = classifyReadingLine("标题里的 # 号不是标记");
    expect(inline.kind).toBe("text");
    expect(inline.displayText).toBe("标题里的 # 号不是标记");
    expect(inline.markerWidth).toBe(0);

    const noSpace = classifyReadingLine("#hashtag 不是标题");
    expect(noSpace.kind).toBe("text");

    const empty = classifyReadingLine("");
    expect(empty.kind).toBe("text");
    expect(empty.displayText).toBe("");
  });

  it("classifies blockquote lines and keeps nested quote markers stripped one level", () => {
    const quote = classifyReadingLine("> 剪藏自 GitHub 仓库");
    expect(quote.kind).toBe("quote");
    expect(quote.displayText).toBe("剪藏自 GitHub 仓库");
    expect(quote.markerWidth).toBe(2);

    const quoteNoSpace = classifyReadingLine(">引用");
    expect(quoteNoSpace.kind).toBe("quote");
    expect(quoteNoSpace.displayText).toBe("引用");
    expect(quoteNoSpace.markerWidth).toBe(1);
  });

  it("marks frontmatter / fenced code lines as plain text so they keep their raw marker characters", () => {
    const rawFrontmatterLine = classifyReadingLine("---");
    expect(rawFrontmatterLine.kind).toBe("text");

    const classified = classifyReadingLines(
      ["---", "title: demo", "---", "# 标题", "> 引文一", "> 引文二", "正文"],
      (index) => index < 3,
    );
    expect(classified.map((c) => c.kind)).toEqual([
      "text",
      "text",
      "text",
      "heading1",
      "quote",
      "quote",
      "text",
    ]);
    expect(classified[3]?.kind).toBe("heading1");
    expect(classified[3]?.quoteEdge).toBeNull();
    expect(classified[4]?.quoteEdge).toBe("start");
    expect(classified[5]?.quoteEdge).toBe("end");
    expect(classified[6]?.quoteEdge).toBeNull();
  });

  it("treats a lone quote line as single and separated quote runs independently", () => {
    const classified = classifyReadingLines(
      ["> 单行引文", "", "> 组一", "> 组一", "正文", "> 组二"],
      () => false,
    );
    expect(classified[0]?.quoteEdge).toBe("single");
    expect(classified[2]?.quoteEdge).toBe("start");
    expect(classified[3]?.quoteEdge).toBe("end");
    expect(classified[5]?.quoteEdge).toBe("single");
  });
});
