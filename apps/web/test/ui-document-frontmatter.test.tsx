// @vitest-environment happy-dom
import { DocumentDetailView } from "@/features/sources/DocumentDetailView";
import { DocumentFrontmatterSection } from "@/features/sources/DocumentFrontmatterSection";
import { WikilinkMarkdownPreview } from "@/features/sources/WikilinkMarkdownPreview";
import { queryKeys } from "@/lib/query-keys";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  it("hides frontmatter by default with body starting at L{N+1}, shows no in-canvas toggle bar, and preserves focusedLine raw expansion", () => {
    const { container } = render(
      <WikilinkMarkdownPreview documentId="doc-fm-2" content={SAMPLE_MD} focusedLine={9} />,
    );

    // v3.6.2 / M41（#153）：阅读态无常驻原始属性切换条，属性核对收口右侧检查器
    expect(screen.queryByTestId("toggle-raw-frontmatter")).toBeNull();

    // 默认隐藏 L1-L7，正文首行为 L8（H1 行剥掉 `#` 标记展示），focusedLine=9 精准高亮 L9
    expect(container.querySelector('[data-line-no="1"]')).toBeNull();
    expect(container.querySelector('[data-line-no="7"]')).toBeNull();
    const line8 = container.querySelector('[data-line-no="8"]');
    const line9 = container.querySelector('[data-line-no="9"]');
    expect(line8?.textContent).toContain("正文标题");
    expect(line8?.querySelector("h2")?.textContent).toContain("正文标题");
    expect(line9?.getAttribute("data-highlighted")).toBe("true");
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

  it("renders Obsidian-style compact links, collapsible long text, section collapse, and inline YAML toggle", () => {
    const longDesc =
      "这是一段超过七十二个字符的详细说明文本，用于在侧栏属性表里验证默认三行截断与行内展开收起交互，避免长段描述一次性撑爆整个右侧属性面板高度。";
    const md = [
      "---",
      "来源: https://github.com/example/cheeses-skills",
      "更新: 2026-12-15",
      `说明: "${longDesc}"`,
      "---",
      "# 正文",
    ].join("\n");

    render(<DocumentFrontmatterSection contentMarkdown={md} />);

    // 链接去协议头精简展示且可点击
    const link = screen.getByRole("link", { name: "github.com/example/cheeses-skills" });
    expect(link.getAttribute("href")).toBe("https://github.com/example/cheeses-skills");

    // 长文本默认折行，点「展开 / 收起」切换
    const expandBtn = screen.getByRole("button", { name: "展开" });
    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();

    // 点击 </> 切换为原始 YAML 源码视图
    fireEvent.click(screen.getByTestId("frontmatter-toggle-yaml"));
    const yamlView = screen.getByTestId("frontmatter-yaml-view");
    expect(yamlView.textContent).toContain("Frontmatter YAML");
    expect(yamlView.textContent).toContain("https://github.com/example/cheeses-skills");

    // 折叠整个区块后隐藏内容
    fireEvent.click(screen.getByTestId("frontmatter-collapse-toggle"));
    expect(screen.queryByTestId("frontmatter-yaml-view")).toBeNull();
  });

  it("renders header without duplicate title, icon-only preview/source Segmented, and low-frequency switches in the more menu", async () => {
    const client = createStaticQueryClient();
    const docId = "doc-fm-header";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: SAMPLE_MD,
      }),
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <DocumentDetailView
          documentId={docId}
          libraryName="demo-vault"
          onOpenCertifiedConcept={() => undefined}
          onOpenPendingConcept={() => undefined}
          onOpenInGraph={() => undefined}
          onBackToOverview={() => undefined}
        />
      </QueryClientProvider>,
    );

    // M41 验收修订：正文 H1 承担标题——页头不再重复显示粗体标题（唯一可见标题在正文）
    expect(screen.queryByText("Markdown 笔记")).toBeNull();
    expect(document.querySelector('[data-testid="document-detail-header-bar"] h3')).toBeNull();

    // 阅读与源码切换为纯图标：title 表达模式
    const seg = screen.getByTestId("document-view-mode-segmented");
    expect(within(seg).getByTitle("实时预览")).toBeTruthy();
    await user.click(within(seg).getByTitle("Markdown 源码"));
    expect(screen.getByTestId("document-markdown-source").textContent).toContain("Kafka 实践");
    await user.click(within(seg).getByTitle("实时预览"));
    expect(screen.getByTestId("document-preview")).toBeTruthy();

    // 低频开关收纳进右上角 ··· 更多面板：打开后才可访问字数 / 行号 / 速收
    await user.click(screen.getByTestId("document-header-more"));
    const wordCount = await screen.findByTestId("document-word-count");
    expect(wordCount.textContent).toContain("约");
    expect(screen.getByTestId("toggle-line-numbers")).toBeTruthy();
    expect(screen.getByTestId("toggle-quick-stash-mode")).toBeTruthy();
  });
});
