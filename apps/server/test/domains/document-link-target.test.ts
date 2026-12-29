import { describe, expect, it } from "vitest";
import { extractFrontmatterTitleAlias } from "../../src/core/visible-doc-link-filter.js";
import { extractDocumentLinks } from "../../src/domains/documents/document-link-extract.js";
import {
  type LinkTargetCatalogEntry,
  buildLinkTargetCatalog,
  resolveDocumentLinkTarget,
} from "../../src/domains/documents/document-link-target.js";

function makeEntry(
  id: string,
  relativePath: string,
  title: string,
  markdown = `# ${title}`,
  titleAlias: string | null = null,
): LinkTargetCatalogEntry {
  return {
    document_id: id,
    relative_path: relativePath,
    title,
    title_alias: titleAlias,
    subpaths: extractDocumentLinks(markdown).subpaths,
  };
}

describe("document-link-target (M36 / VAL-18 / VAL-19)", () => {
  it("reads a valid YAML title as a bare-link alias and ignores invalid YAML", () => {
    expect(extractFrontmatterTitleAlias("---\ntitle: 灰度发布手册\n---\n# 文件标题")).toBe(
      "灰度发布手册",
    );
    expect(extractFrontmatterTitleAlias("---\ntitle:   \n---\n# 文件标题")).toBeNull();
    expect(extractFrontmatterTitleAlias("---\ntitle: [灰度\n---\n# 文件标题")).toBeNull();
    expect(extractFrontmatterTitleAlias("---\ntitle: A\ntitle: B\n---\n")).toBeNull();
    expect(extractFrontmatterTitleAlias("---\ntitle: [A, B]\n---\n")).toBeNull();
    expect(extractFrontmatterTitleAlias("# 文件标题")).toBeNull();
  });

  it("never falls back to short name when an explicit path or relative link misses", () => {
    const target = makeEntry("doc-1", "ops/checklist.md", "回滚检查单");
    const catalog = buildLinkTargetCatalog([target]);
    const extracted = extractDocumentLinks(
      "显式双链 [[wrong/checklist]] 与相对链接 [错路径](../missing/checklist.md)。",
    ).links;

    expect(resolveDocumentLinkTarget("notes/a.md", extracted[0]!, catalog).status).toBe(
      "unresolved",
    );
    expect(resolveDocumentLinkTarget("notes/a.md", extracted[1]!, catalog).status).toBe(
      "unresolved",
    );
  });

  it("marks short-name wikilinks ambiguous when duplicates exist in active or excluded directories", () => {
    const activeA = makeEntry("doc-a", "team-a/checklist.md", "检查单 A");
    const activeB = makeEntry("doc-b", "team-b/checklist.md", "检查单 B");
    const links = extractDocumentLinks(
      "短名 [[checklist]] 与明确路径 [[team-a/checklist]]。",
    ).links;

    // 活跃库内存在两个同名文件：短名歧义，明确路径可解析
    const catalogBothActive = buildLinkTargetCatalog([activeA, activeB]);
    expect(resolveDocumentLinkTarget("notes/x.md", links[0]!, catalogBothActive).status).toBe(
      "ambiguous",
    );
    expect(resolveDocumentLinkTarget("notes/x.md", links[1]!, catalogBothActive)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-a",
    });

    // 排除 team-b 后，team-b/checklist.md 进入已排除路径安全清单：
    // 短名仍必须保持 ambiguous，绝不自动改绑到剩余的 team-a/checklist.md！
    const catalogWithExcluded = buildLinkTargetCatalog([activeA], ["team-b/checklist.md"], true);
    expect(resolveDocumentLinkTarget("notes/x.md", links[0]!, catalogWithExcluded).status).toBe(
      "ambiguous",
    );
    expect(resolveDocumentLinkTarget("notes/x.md", links[1]!, catalogWithExcluded)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-a",
    });
  });

  it("never guesses short-name links when catalogComplete is false", () => {
    const onlyDoc = makeEntry("doc-only", "ops/checklist.md", "检查单");
    const incompleteCatalog = buildLinkTargetCatalog([onlyDoc], [], false);
    const link = extractDocumentLinks("短名 [[checklist]]").links[0]!;

    expect(resolveDocumentLinkTarget("notes/x.md", link, incompleteCatalog).status).toBe(
      "ambiguous",
    );
  });

  it("resolves bare wikilinks by unique frontmatter title and keeps title collisions ambiguous", () => {
    const guide = makeEntry(
      "doc-guide",
      "ops/2026-guide.md",
      "2026 发布指南",
      "# 2026 发布指南",
      "灰度发布手册",
    );
    const handbook = makeEntry("doc-handbook", "ops/handbook.md", "发布手册");
    const titleLink = extractDocumentLinks("按标题打开 [[灰度发布手册]]").links[0]!;
    const duplicateTitleLink = extractDocumentLinks("同名标题 [[发布手册]]").links[0]!;

    const uniqueCatalog = buildLinkTargetCatalog([guide, handbook]);
    expect(resolveDocumentLinkTarget("notes/a.md", titleLink, uniqueCatalog)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-guide",
    });

    const duplicate = makeEntry("doc-duplicate", "ops/another.md", "发布手册");
    const duplicateCatalog = buildLinkTargetCatalog([guide, handbook, duplicate]);
    expect(
      resolveDocumentLinkTarget("notes/a.md", duplicateTitleLink, duplicateCatalog).status,
    ).toBe("ambiguous");

    const excludedTitle = buildLinkTargetCatalog(
      [guide],
      [{ relative_path: "archive/handbook.md", title: "历史手册", title_alias: "灰度发布手册" }],
    );
    expect(resolveDocumentLinkTarget("notes/a.md", titleLink, excludedTitle).status).toBe(
      "ambiguous",
    );
  });

  it("resolves heading and block subpaths and marks target_subpath_missing without guessing", () => {
    const target = makeEntry(
      "doc-t",
      "ops/runbook.md",
      "执行手册",
      ["# 执行手册", "", "## 回滚步骤", "", "先切流量。 ^cut-1"].join("\n"),
    );
    const catalog = buildLinkTargetCatalog([target]);
    const links = extractDocumentLinks(
      "命中章节 [[runbook#回滚步骤]]，命中块 [[runbook#^cut-1]]，失效章节 [[runbook#不存在]]，失效块 [[runbook#^missing]]。",
    ).links;

    expect(resolveDocumentLinkTarget("notes/a.md", links[0]!, catalog)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-t",
      target_line: 3,
      target_subpath_missing: false,
    });
    expect(resolveDocumentLinkTarget("notes/a.md", links[1]!, catalog)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-t",
      target_line: 5,
      target_subpath_missing: false,
    });
    expect(resolveDocumentLinkTarget("notes/a.md", links[2]!, catalog)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-t",
      target_line: null,
      target_subpath_missing: true,
    });
    expect(resolveDocumentLinkTarget("notes/a.md", links[3]!, catalog)).toMatchObject({
      status: "resolved",
      target_document_id: "doc-t",
      target_line: null,
      target_subpath_missing: true,
    });
  });
});
