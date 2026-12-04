import { describe, expect, it } from "vitest";
import {
  applyWikiToFreeform,
  extractKeyPointsAndFreeBody,
  patchConceptKeyPoints,
  splitMarkdownFrontmatter,
} from "../../src/core/block-patcher.js";

describe("core/block-patcher", () => {
  it("replaces only ## 要点 while preserving every single byte of ## 说明与思考 (tables, subheadings, fake ## 要点 inside code fences)", () => {
    const freeBodySection = [
      "## 说明与思考",
      "",
      "这是一段用户手写说明，包含自定义三级标题和对比表。",
      "",
      "### 对比表",
      "",
      "| 机制 | 优势 | 注意点 |",
      "| :--- | :--- | :--- |",
      "| 顺序写 | 极高吞吐 | 需配合分区扩容 |",
      "",
      "### 代码块里的假标题示例（必须免疫）",
      "",
      "```markdown",
      "## 要点",
      "- 这是代码块里面的假要点，绝不能被替换或解析",
      "```",
      "",
      "~~~markdown",
      "## 要点",
      "- 这是波浪线代码块里面的假要点",
      "~~~",
      "",
      "结尾保留精确空行与标点！  ",
      "",
    ].join("\n");

    const originalBody = [
      "",
      "# Apache Kafka",
      "",
      "## 要点",
      "- 旧要点 1",
      "- 旧要点 2",
      "",
      freeBodySection,
    ].join("\n");

    const patched = patchConceptKeyPoints(
      originalBody,
      ["新要点 A：磁盘顺序写", "新要点 B：零拷贝传输", "新要点 C：分区并发"],
      "Apache Kafka",
    );

    // Byte-for-byte verification of everything from `## 说明与思考` to EOF
    const originalFreeIdx = originalBody.indexOf("## 说明与思考");
    const patchedFreeIdx = patched.indexOf("## 说明与思考");
    expect(originalFreeIdx).toBeGreaterThan(-1);
    expect(patchedFreeIdx).toBeGreaterThan(-1);
    expect(patched.slice(patchedFreeIdx)).toBe(originalBody.slice(originalFreeIdx));

    // Byte-for-byte verification of prefix before `## 要点`
    const originalHeadingIdx = originalBody.indexOf("## 要点");
    const patchedHeadingIdx = patched.indexOf("## 要点");
    expect(patched.slice(0, patchedHeadingIdx)).toBe(originalBody.slice(0, originalHeadingIdx));

    // Verify new key points are extracted cleanly and fake bullets in code blocks are ignored
    const extracted = extractKeyPointsAndFreeBody(patched);
    expect(extracted.hasKeyPointsHeading).toBe(true);
    expect(extracted.keyPoints).toEqual([
      "新要点 A：磁盘顺序写",
      "新要点 B：零拷贝传输",
      "新要点 C：分区并发",
    ]);
    expect(extracted.freeBody).toContain("这是代码块里面的假要点");
    expect(extracted.freeBody).toContain("这是波浪线代码块里面的假要点");
  });

  it("ignores a fake ## 要点 inside a fenced code block that appears BEFORE the real ## 要点", () => {
    const body = [
      "",
      "# 测试概念",
      "",
      "```markdown",
      "## 要点",
      "- 假要点（在真正要点之前）",
      "```",
      "",
      "## 要点",
      "- 真旧要点",
      "",
      "## 说明与思考",
      "用户正文不可丢。",
      "",
    ].join("\n");

    const patched = patchConceptKeyPoints(body, ["真新要点"], "测试概念");

    expect(patched).toContain("- 假要点（在真正要点之前）");
    expect(patched).toContain("- 真新要点");
    expect(patched).not.toContain("- 真旧要点");
    expect(patched.endsWith("## 说明与思考\n用户正文不可丢。\n")).toBe(true);
  });

  it("safely inserts ## 要点 right after # 标题 when user deleted ## 要点 in Obsidian, without erasing free body", () => {
    const freeContent = [
      "## 说明与思考",
      "这是用户在 Obsidian 手写的长篇分析。",
      "",
      "| 列 A | 列 B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
    ].join("\n");

    const originalBody = `\n# 死信队列\n\n${freeContent}`;
    const patched = patchConceptKeyPoints(
      originalBody,
      ["消费失败达到重试上限后转入隔离队列"],
      "死信队列",
    );

    expect(patched).toContain("# 死信队列\n\n## 要点\n- 消费失败达到重试上限后转入隔离队列\n");
    const freeIdx = patched.indexOf("## 说明与思考");
    expect(freeIdx).toBeGreaterThan(-1);
    expect(patched.slice(freeIdx)).toBe(freeContent);

    const extracted = extractKeyPointsAndFreeBody(patched);
    expect(extracted.keyPoints).toEqual(["消费失败达到重试上限后转入隔离队列"]);
    expect(extracted.freeBody).toBe(freeContent.trim());
  });

  it("preserves CRLF line endings when patching Windows-formatted files", () => {
    const freePart = "## 说明与思考\r\n保留 Windows 换行符。\r\n";
    const body = `\r\n# CRLF 概念\r\n\r\n## 要点\r\n- 旧条\r\n\r\n${freePart}`;

    const patched = patchConceptKeyPoints(body, ["新条 1", "新条 2"], "CRLF 概念");
    expect(patched).toContain("## 要点\r\n- 新条 1\r\n- 新条 2\r\n\r\n");
    expect(patched.slice(patched.indexOf("## 说明与思考"))).toBe(freePart);
  });

  it("splits frontmatter with accurate 1-based start line offset", () => {
    const raw = `---\nspec_version: "1.0"\nname: "Kafka"\n---\n\n# Kafka\n`;
    const split = splitMarkdownFrontmatter(raw);
    expect(split.hasFrontmatter).toBe(true);
    expect(split.frontmatterStartLine).toBe(2);
    expect(split.frontmatterRaw).toBe('spec_version: "1.0"\nname: "Kafka"\n');
    expect(split.bodyRaw).toBe("\n# Kafka\n");
  });

  // --- 1.0 Wiki 双区保护（契约 06 §2.3 第 2 条 / ADR-052，M9 接线面） ---

  it("applyWikiToFreeform fill: replaces only ## 说明与思考 while keeping frontmatter bytes and ## 要点 byte-identical", () => {
    const body = [
      "",
      "# Apache Kafka",
      "",
      "## 要点",
      "- 顺序写盘",
      "",
      "## 说明与思考",
      "",
      "旧的手写自由正文。",
      "",
    ].join("\n");

    const filled = applyWikiToFreeform(body, "LLM 生成的综述草稿。\n\n- 结论 A\n- 结论 B", "fill");
    expect(filled).toBe(
      [
        "",
        "# Apache Kafka",
        "",
        "## 要点",
        "- 顺序写盘",
        "",
        "## 说明与思考",
        "",
        "LLM 生成的综述草稿。",
        "",
        "- 结论 A",
        "- 结论 B",
        "",
      ].join("\n"),
    );

    // 代码块中的假要点字样保持原样（要点区不受影响）
    expect(filled).toContain("## 要点\n- 顺序写盘");
  });

  it("applyWikiToFreeform append: preserves every original free-body byte (lists, code fences with fake headings) and appends at the end", () => {
    const freeSection = [
      "## 说明与思考",
      "",
      "1. 手写列表项一",
      "2. 手写列表项二",
      "",
      "```markdown",
      "## 要点",
      "## 说明与思考",
      "- 代码块里的假标题必须免疫",
      "```",
      "",
      "结尾行。",
      "",
    ].join("\n");
    const body = `\n# 概念\n\n## 要点\n- 要点甲\n\n${freeSection}`;

    const appended = applyWikiToFreeform(body, "AI 追加的综述。", "append");
    const appendedFree = appended.slice(appended.indexOf("## 说明与思考"));
    // 原有自由正文逐字节保留（含代码块与假标题），草稿接在内容末尾
    expect(appendedFree.startsWith(freeSection)).toBe(true);
    expect(appendedFree).toContain("AI 追加的综述。");
    expect(appendedFree.indexOf("## 说明与思考")).toBe(0);
    // 要点区逐字节不变
    expect(appended).toContain("## 要点\n- 要点甲\n\n");
  });

  it("applyWikiToFreeform appends after fenced blocks inside the free section without touching them", () => {
    const body = [
      "",
      "# 围栏概念",
      "",
      "## 说明与思考",
      "手写段落。",
      "",
      "~~~",
      "## 说明与思考",
      "围栏内的假自由正文区（不得二次命中）",
      "~~~",
      "",
      "尾行",
    ].join("\n");

    const appended = applyWikiToFreeform(body, "草稿尾。", "append");
    // 只命中围栏外第一个真标题，追加发生在「尾行」之后而非围栏内部
    expect(appended).toContain("~~~\n## 说明与思考\n围栏内的假自由正文区（不得二次命中）\n~~~");
    expect(appended.endsWith("草稿尾。\n")).toBe(true);
    expect(appended).toContain("手写段落。");
  });

  it("applyWikiToFreeform creates the section at EOF when missing and keeps bytes for CRLF bodies", () => {
    expect(applyWikiToFreeform("", "草稿", "fill")).toBe("## 说明与思考\n草稿\n");
    expect(applyWikiToFreeform("\n# 概念\n\n## 要点\n- 甲", "草稿", "append")).toBe(
      "\n# 概念\n\n## 要点\n- 甲\n\n## 说明与思考\n草稿\n",
    );

    const crlfBody = "## 说明与思考\r\n手写。\r\n";
    const crlfFilled = applyWikiToFreeform(crlfBody, "草稿。", "fill");
    expect(crlfFilled).toBe("## 说明与思考\r\n\r\n草稿。\r\n");
  });
});
