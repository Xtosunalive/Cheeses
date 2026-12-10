import type { Evidence } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { patchConceptEvidencePaths } from "../../src/core/concept-evidence-paths.js";

/**
 * 概念页证据路径定点补丁（#76）：扫描对账回写真身时，只允许 `evidence[].relative_path` 的值
 * 变化——正文、注释、键序、引号风格、行尾与其余 frontmatter 逐字节不变；做不到逐行定位
 * 的写法必须拒绝（返回 null），由调用方保持原文件不动。
 */

const evidence = (document_id: string, relative_path: string): Evidence => ({
  document_id,
  relative_path,
  content_hash: "hash-1",
  locator: "L3",
  excerpt: "产品化自我介绍框架要点。",
});

const CANONICAL = [
  "---",
  'spec_version: "1.0"',
  "id: c-1",
  "domain_ids:",
  "  - default",
  "name: 示例概念",
  "aliases: []",
  "summary: 简介",
  "tags: []",
  "certification: certified",
  "ontology_version: 7",
  "properties: {}",
  "evidence:",
  "  - document_id: d-1",
  "    relative_path: 旧目录/interview.md",
  "    content_hash: hash-1",
  "    locator: L3",
  "    excerpt: 产品化自我介绍框架要点。",
  "  - document_id: d-2",
  "    relative_path: notes/plan.md",
  "    content_hash: hash-2",
  "    locator: L10",
  "    excerpt: |-",
  "      多行摘录",
  "      第二行",
  "---",
  "",
  "# 示例概念",
  "",
  "## 要点",
  "",
  "- 要点一",
  "",
  "## 说明与思考",
  "",
  "手写正文里的 relative_path: 不是证据，不许被改",
  "",
].join("\n");

function differingLineIndexes(before: string, after: string): number[] {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  expect(afterLines).toHaveLength(beforeLines.length);
  return beforeLines.flatMap((line, index) => (line === afterLines[index] ? [] : [index]));
}

describe("patchConceptEvidencePaths", () => {
  it("只改目标路径行：其余 frontmatter 与正文逐字节不变", () => {
    const patched = patchConceptEvidencePaths(CANONICAL, [
      evidence("d-1", "新目录/interview.md"),
      evidence("d-2", "notes/plan.md"),
    ]);
    expect(patched).not.toBeNull();
    expect(differingLineIndexes(CANONICAL, patched as string)).toEqual([14]);
    expect(patched).toContain("    relative_path: 新目录/interview.md\n    content_hash: hash-1\n");
    // 多行摘录与正文（含长得像路径键的句子）原样保留
    expect(patched).toContain("    excerpt: |-\n      多行摘录\n      第二行\n");
    expect(patched).toContain("手写正文里的 relative_path: 不是证据，不许被改\n");
  });

  it("没有任何路径变化时原样返回同一引用", () => {
    const same = [evidence("d-1", "旧目录/interview.md"), evidence("d-2", "notes/plan.md")];
    expect(patchConceptEvidencePaths(CANONICAL, same)).toBe(CANONICAL);
  });

  it("保留手写注释、单引号与键序", () => {
    const handWritten = [
      "---",
      "# 归属：产品组",
      'spec_version: "1.0"',
      "evidence:",
      "  - document_id: d-1",
      "    relative_path: '旧目录/interview.md'",
      "    content_hash: hash-1",
      "    locator: L3",
      "    excerpt: 摘录",
      "id: c-1",
      "name: 示例概念",
      "---",
      "# 示例概念",
      "",
    ].join("\n");
    const patched = patchConceptEvidencePaths(handWritten, [
      evidence("d-1", "新目录/interview.md"),
    ]);
    expect(patched).not.toBeNull();
    expect(differingLineIndexes(handWritten, patched as string)).toEqual([5]);
    expect(patched).toContain("# 归属：产品组\n");
    expect(patched).toContain("    relative_path: '新目录/interview.md'\n");
  });

  it("CRLF 文件保持 CRLF 行尾", () => {
    const crlf = CANONICAL.replace(/\n/g, "\r\n");
    const patched = patchConceptEvidencePaths(crlf, [
      evidence("d-1", "新目录/interview.md"),
      evidence("d-2", "notes/plan.md"),
    ]);
    expect(patched).not.toBeNull();
    expect(patched).toBe(crlf.replace("旧目录/interview.md", "新目录/interview.md"));
    // 不残留裸 LF：去掉所有 CRLF 后不应再有任何换行符
    expect((patched as string).replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("保留 UTF-8 BOM", () => {
    const withBom = `\uFEFF${CANONICAL}`;
    const patched = patchConceptEvidencePaths(withBom, [
      evidence("d-1", "新目录/interview.md"),
      evidence("d-2", "notes/plan.md"),
    ]);
    expect(patched?.startsWith("\uFEFF---\n")).toBe(true);
    expect(patched).toContain("    relative_path: 新目录/interview.md\n");
  });

  it("流式写法无法逐行定位时拒绝回写", () => {
    const flowStyle = [
      "---",
      'spec_version: "1.0"',
      "id: c-1",
      "domain_ids: [default]",
      "name: 示例概念",
      "aliases: []",
      "summary: 简介",
      "tags: []",
      "certification: certified",
      "ontology_version: 7",
      "properties: {}",
      "evidence: [{document_id: d-1, relative_path: 旧目录/interview.md, content_hash: hash-1, locator: L3, excerpt: 摘录}]",
      "---",
      "# 示例概念",
      "",
    ].join("\n");
    expect(
      patchConceptEvidencePaths(flowStyle, [evidence("d-1", "新目录/interview.md")]),
    ).toBeNull();
  });

  it("证据条数与文件不符、或缺少 frontmatter 时拒绝", () => {
    expect(
      patchConceptEvidencePaths(CANONICAL, [evidence("d-1", "新目录/interview.md")]),
    ).toBeNull();
    expect(
      patchConceptEvidencePaths("# 没有 frontmatter\n", [evidence("d-1", "新目录/interview.md")]),
    ).toBeNull();
  });
});
