// @vitest-environment happy-dom
import { DocumentDetailView } from "@/features/sources/DocumentDetailView";
import { WikilinkMarkdownPreview } from "@/features/sources/WikilinkMarkdownPreview";
import { queryKeys } from "@/lib/query-keys";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  buildDocumentDetail,
  createStaticQueryClient,
  renderWithQueryClient,
  setupDomShims,
} from "./helpers/ui-test-utils";

const SAMPLE_MD = [
  "---",
  'title: "Kafka 实践"',
  "project: cheeses",
  "tags: [kafka, mq]",
  "meta:",
  "  owner: Alice",
  "---",
  "# 正文标题",
  "第一段包含 [[Apache Kafka]]。",
].join("\n");

beforeAll(() => {
  setupDomShims();
});

afterEach(() => {
  cleanup();
});

describe("Document frontmatter sidebar & raw toggle (v3.6 验 7.5)", () => {
  it("renders read-only 文档属性 in right SidePanel for valid YAML and omits it when absent or broken", () => {
    const client = createStaticQueryClient();
    const docId = "doc-fm-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: SAMPLE_MD,
      }),
    );

    const html = renderWithQueryClient(
      client,
      <DocumentDetailView
        documentId={docId}
        libraryName="demo-vault"
        onOpenCertifiedConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOverview={() => undefined}
      />,
    );

    const sidePanelIdx = html.indexOf('data-testid="side-panel"');
    const fmIdx = html.indexOf('data-testid="document-frontmatter-section"');
    expect(sidePanelIdx).toBeGreaterThan(-1);
    expect(fmIdx).toBeGreaterThan(sidePanelIdx);
    expect(html).toContain("文档属性");
    expect(html).toContain("Kafka 实践");
    expect(html).toContain("kafka");
    expect(html).toContain("mq");
    expect(html).toContain("Alice");

    const brokenClient = createStaticQueryClient();
    brokenClient.setQueryData(
      queryKeys.documentDetail("doc-fm-broken"),
      buildDocumentDetail({
        documentId: "doc-fm-broken",
        contentMarkdown: "---\nbroken line without colon\n---\n# 正文",
      }),
    );
    const brokenHtml = renderWithQueryClient(
      brokenClient,
      <DocumentDetailView
        documentId="doc-fm-broken"
        libraryName="demo-vault"
        onOpenCertifiedConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOverview={() => undefined}
      />,
    );
    expect(brokenHtml).not.toContain('data-testid="document-frontmatter-section"');
    expect(brokenHtml).toContain("broken line without colon");
  });

  it("hides frontmatter by default with body starting at L{N+1}, toggles L1-LN raw lines, and preserves focusedLine", () => {
    const { container } = render(
      <WikilinkMarkdownPreview documentId="doc-fm-2" content={SAMPLE_MD} focusedLine={9} />,
    );

    // 默认隐藏 L1-L7，正文首行为 L8，focusedLine=9 精准高亮 L9
    expect(container.querySelector('[data-line-no="1"]')).toBeNull();
    expect(container.querySelector('[data-line-no="7"]')).toBeNull();
    const line8 = container.querySelector('[data-line-no="8"]');
    const line9 = container.querySelector('[data-line-no="9"]');
    expect(line8?.textContent).toContain("# 正文标题");
    expect(line9?.getAttribute("data-highlighted")).toBe("true");

    // 点击「查看原始属性行」展开 L1-L7
    const toggleBtn = screen.getByTestId("toggle-raw-frontmatter");
    expect(toggleBtn.textContent).toContain("查看原始属性行");
    fireEvent.click(toggleBtn);

    expect(container.querySelector('[data-line-no="1"]')?.textContent).toContain("---");
    expect(container.querySelector('[data-line-no="2"]')?.textContent).toContain("Kafka 实践");
    expect(container.querySelector('[data-line-no="7"]')?.textContent).toContain("---");
    expect(container.querySelector('[data-line-no="8"]')?.textContent).toContain("# 正文标题");
    expect(toggleBtn.textContent).toContain("收起原始属性行");

    // 再次点击收起，恢复隐藏 L1-L7 且正文仍从 L8 起算
    fireEvent.click(toggleBtn);
    expect(container.querySelector('[data-line-no="1"]')).toBeNull();
    expect(container.querySelector('[data-line-no="8"]')?.textContent).toContain("# 正文标题");
  });

  it("auto-expands raw frontmatter lines when focusedLine falls inside L1-LN", () => {
    const { container } = render(
      <WikilinkMarkdownPreview documentId="doc-fm-3" content={SAMPLE_MD} focusedLine={3} />,
    );

    const line3 = container.querySelector('[data-line-no="3"]');
    expect(line3).not.toBeNull();
    expect(line3?.textContent).toContain("project: cheeses");
    expect(line3?.getAttribute("data-highlighted")).toBe("true");
  });
});
