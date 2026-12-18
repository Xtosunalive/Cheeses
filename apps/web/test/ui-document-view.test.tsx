// @vitest-environment happy-dom
import { DocumentDetailView } from "@/features/sources/DocumentDetailView";
import { QuickCreateConceptForm } from "@/features/sources/QuickCreateConceptForm";
import { queryKeys } from "@/lib/query-keys";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDocumentDetail,
  createStaticQueryClient,
  renderWithQueryClient,
  setupDomShims,
} from "./helpers/ui-test-utils";

describe("SPEC document view contracts (SidePanel placement, 8-color disambiguation, reading card, copy norms)", () => {
  afterEach(() => {
    cleanup();
  });

  /**
   * v3.6.2 / M41：本文概念收进检查器「概念」页签（默认挂载「属性」页），概念行断言
   * 统一走交互渲染 + 页签切换后取容器 HTML。
   */
  async function renderDetailHtml(
    client: ReturnType<typeof createStaticQueryClient>,
    props: { documentId: string; libraryName?: string },
  ): Promise<string> {
    setupDomShims();
    const { container } = render(
      <QueryClientProvider client={client}>
        <DocumentDetailView
          documentId={props.documentId}
          libraryName={props.libraryName ?? "demo-vault"}
          onOpenCertifiedConcept={() => undefined}
          onOpenPendingConcept={() => undefined}
          onOpenInGraph={() => undefined}
          onBackToOverview={() => undefined}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "概念" }));
    // 等详情数据与概念页签内容就绪后再取 HTML
    await screen.findByTestId("document-mentioned-concepts");
    return container.innerHTML;
  }

  it("DocumentDetailView places 本文概念 inside right SidePanel (pending first) instead of bottom of main article", async () => {
    const client = createStaticQueryClient();
    const docId = "doc-side-panel-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: "# Kafka 实践笔记\n使用 [[Apache Kafka]] 与 [[死信队列]]。",
        mentionedConcepts: [
          {
            kind: "certified",
            id: "c-kafka",
            name: "Apache Kafka",
            locator: "L2",
            excerpt: "使用 [[Apache Kafka]]",
          },
          {
            kind: "pending",
            pending_key: "死信队列",
            name: "死信队列",
            locator: "L2",
            excerpt: "与 [[死信队列]]",
          },
        ],
      }),
    );

    const html = await renderDetailHtml(client, { documentId: docId });

    const sidePanelIdx = html.indexOf('data-testid="side-panel"');
    const mentionedIdx = html.indexOf('data-testid="document-mentioned-concepts"');
    expect(sidePanelIdx).toBeGreaterThan(-1);
    expect(mentionedIdx).toBeGreaterThan(sidePanelIdx);

    // Pending concept appears before certified concept inside SidePanel
    const pendingIdx = html.indexOf('data-concept-name="死信队列"');
    const certifiedIdx = html.indexOf('data-concept-name="Apache Kafka"');
    expect(pendingIdx).toBeGreaterThan(mentionedIdx);
    expect(certifiedIdx).toBeGreaterThan(pendingIdx);
  });

  it("DocumentDetailView assigns distinct colors per concept while sharing color across aliases, and the concepts tab renders a pure navigation list without an inline detail card", async () => {
    const client = createStaticQueryClient();
    const docId = "doc-color-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: "采用 [[Apache Kafka]] 配合 [[死信队列]]，并别名引用 [[Kafka]]。",
        mentionedConcepts: [
          {
            kind: "pending",
            pending_key: "死信队列",
            name: "死信队列",
            locator: "L1",
            excerpt: "[[死信队列]]",
            lines: [1],
            matched_targets: ["死信队列"],
          },
          {
            kind: "certified",
            id: "c-kafka",
            name: "Apache Kafka",
            locator: "L1",
            excerpt: "[[Apache Kafka]]",
            lines: [1],
            matched_targets: ["Apache Kafka", "Kafka"],
          },
        ],
      }),
    );

    const docHtml = await renderDetailHtml(client, { documentId: docId });

    // Pending 死信队列 gets colorIndex 0, certified Apache Kafka + alias Kafka BOTH get colorIndex 1
    expect(docHtml).toContain('data-concept-key="pending::死信队列" data-color-index="0"');
    expect(docHtml).toContain('data-concept-key="certified::c-kafka" data-color-index="1"');
    // ADR-078：检查器行圆点 = 确认状态唯一承载（pending 行琥珀点，aria-label 承载文案）
    expect(docHtml).toContain('aria-label="待确认"');
    const kafkaColorMatches = docHtml.match(
      /data-concept-key="certified::c-kafka" data-color-index="1"/g,
    );
    // Sidebar row + [[Apache Kafka]] + [[Kafka]] = 3 matches with identical colorIndex 1
    expect(kafkaColorMatches?.length).toBe(3);

    // M41 验收修订：概念 Tab = 纯导航清单（单行 + 右对齐 L 行号），无内嵌展开详情卡，
    // 详情统一由正文词旁浮卡承载（互斥原则）
    expect(docHtml).toContain('data-testid="mentioned-concept-row"');
    expect(docHtml).toContain('data-testid="mentioned-concept-locator"');
    expect(docHtml).not.toContain('data-testid="doc-concept-reading-card"');
    expect(docHtml).toContain('data-testid="btn-locate-mentioned-concept"');
  });

  it("DocumentDetailView renders source_tags and highlights evidence-linked plain-text concepts; QuickCreateConceptForm shows suggested source tags", () => {
    const client = createStaticQueryClient();
    const docId = "doc-evidence-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: "# Kafka 实践笔记\n排查吞吐瓶颈时需区分顺序写压力。 #架构实践",
        mentionedConcepts: [
          {
            kind: "certified",
            id: "c-seq",
            name: "顺序写压力",
            locator: "L2",
            excerpt: "排查吞吐瓶颈时需区分顺序写压力。",
            lines: [2],
            matched_targets: ["顺序写压力"],
            match_source: "evidence",
          },
        ],
        sourceTags: ["架构实践", "消息队列"],
      }),
    );

    const docHtml = renderWithQueryClient(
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

    // v3.6.2 / M41 信息去重：原文标签节与正文行内标签 / 文档属性重复，侧栏不再重复聚合；
    // 用户正文行内 #标签 与证据药丸完整保留
    expect(docHtml).not.toContain('data-testid="document-source-tags"');
    expect(docHtml).toContain("#架构实践");
    expect(docHtml).not.toContain("#消息队列");
    expect(docHtml).toContain('data-match-source="evidence"');
    expect(docHtml).toContain("顺序写压力");

    const formHtml = renderWithQueryClient(
      client,
      <QuickCreateConceptForm
        initialName="顺序写压力"
        documentId={docId}
        relativePath="notes/kafka.md"
        contentHash="sha256:111"
        lineNo={2}
        excerpt="排查吞吐瓶颈时需区分顺序写压力。"
        suggestedTags={["架构实践", "消息队列"]}
        onCreated={() => undefined}
        onCancel={() => undefined}
      />,
    );

    expect(formHtml).toContain('value="顺序写压力"');
    expect(formHtml).toContain("来自原文标签");
    expect(formHtml).toContain('data-testid="btn-suggest-quick-create-tag-架构实践"');
    expect(formHtml).toContain("自动绑定出处");
    expect(formHtml).toContain("只读溯源，不改原文");
    expect(formHtml).not.toContain("·");
  });

  it("enforces copy & hierarchy norms: TopBar dedup, path row + domains in 属性 tab, concepts sorted by L<n> in 概念 tab, and no redundant H1 path subtitle", async () => {
    // 1. AppTopBar omits redundant library Tag when libraryName === "cheeses"
    const client = createStaticQueryClient();
    const docId = "doc-norm-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown:
          "---\ntags: [架构]\n---\n# Kafka 实践笔记\n行2 [[Redis]]\n行3\n行4 [[Apache Kafka]]",
        mentionedConcepts: [
          {
            kind: "certified",
            id: "c-kafka",
            name: "Apache Kafka",
            locator: "L4",
            excerpt: "[[Apache Kafka]]",
            lines: [4],
            matched_targets: ["Apache Kafka"],
          },
          {
            kind: "certified",
            id: "c-redis",
            name: "Redis",
            locator: "L2",
            excerpt: "[[Redis]]",
            lines: [2],
            matched_targets: ["Redis"],
          },
        ],
      }),
    );

    const html = await renderDetailHtml(client, { documentId: docId, libraryName: "cheeses" });

    // v3.6.2 / M41：属性页承载 文档属性 → 原文路径（Obsidian 图标 + 复制）→ 所属知识域；
    // 概念页承载本文概念，Obsidian 动作不再以文字按钮重复出现
    const frontmatterIdx = html.indexOf('data-testid="document-frontmatter-section"');
    const pathRowIdx = html.indexOf('data-testid="document-path-row"');
    const domainsIdx = html.indexOf('data-testid="document-resolved-domains"');
    const conceptsIdx = html.indexOf('data-testid="document-mentioned-concepts"');
    expect(frontmatterIdx).toBeGreaterThan(-1);
    expect(pathRowIdx).toBeGreaterThan(frontmatterIdx);
    expect(domainsIdx).toBeGreaterThan(pathRowIdx);
    expect(conceptsIdx).toBeGreaterThan(domainsIdx);
    expect(html).toContain('aria-label="在 Obsidian 打开：notes/kafka.md"');
    expect(html).toContain('data-testid="btn-copy-document-path"');
    expect(html).not.toContain('data-testid="side-panel-relative-path"');
    expect(html).not.toContain(">本地路径<");

    // Main document body does NOT repeat notes/kafka.md under H1
    const mainEndIdx = html.indexOf('data-testid="side-panel"');
    expect(html.slice(0, mainEndIdx)).not.toContain("notes/kafka.md");

    // Line-ascending sort: Redis (L2) comes before Apache Kafka (L4)
    expect(html.indexOf('data-concept-name="Redis"')).toBeLessThan(
      html.indexOf('data-concept-name="Apache Kafka"'),
    );
    expect(html).toContain(">L2<");
    expect(html).toContain(">L4<");
    // v1.2 状态灯收敛（ADR-068 ⑧）→ ADR-078 圆点语义全站收敛（用户裁决）：检查器行圆点
    // = 确认状态唯一承载（本夹具全部 certified → 柔和绿点；待确认断言见 8 色分色用例）；
    // 状态文字徽标与计数重复仍禁止
    expect(html).toContain('aria-label="已确认"');
    expect(html).not.toContain('data-testid="concept-card-status"');
  });
});
