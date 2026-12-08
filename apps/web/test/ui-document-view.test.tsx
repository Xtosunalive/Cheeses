import { DocumentConceptReadingCard } from "@/features/sources/DocumentConceptReadingCard";
import { DocumentDetailView } from "@/features/sources/DocumentDetailView";
import { QuickCreateConceptForm } from "@/features/sources/QuickCreateConceptForm";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  buildDocumentDetail,
  buildKafkaConceptDetail,
  createStaticQueryClient,
  renderWithQueryClient,
} from "./helpers/ui-test-utils";

describe("SPEC document view contracts (SidePanel placement, 8-color disambiguation, reading card, copy norms)", () => {
  it("DocumentDetailView places 本文概念 inside right SidePanel (pending first) instead of bottom of main article", () => {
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
    const mentionedIdx = html.indexOf('data-testid="document-mentioned-concepts"');
    expect(sidePanelIdx).toBeGreaterThan(-1);
    expect(mentionedIdx).toBeGreaterThan(sidePanelIdx);

    // Pending concept appears before certified concept inside SidePanel
    const pendingIdx = html.indexOf('data-concept-name="死信队列"');
    const certifiedIdx = html.indexOf('data-concept-name="Apache Kafka"');
    expect(pendingIdx).toBeGreaterThan(mentionedIdx);
    expect(certifiedIdx).toBeGreaterThan(pendingIdx);
  });

  it("DocumentDetailView assigns distinct colors per concept while sharing color across aliases, and DocumentConceptReadingCard separates in-doc vs cross-doc relations", () => {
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

    // Inline Reading Card separates in-doc relations from cross-doc relations
    const readingDetail: ConceptDetailResponse = {
      ...buildKafkaConceptDetail({
        keyPoints: ["顺序写盘", "零拷贝传输"],
        properties: { 通信协议: "TCP" },
      }),
      file_sha256: "sha256:abc",
      relations: [
        {
          id: "r1",
          source_id: "c-kafka",
          target_id: "c-dlq",
          relation_type: "DEPENDS_ON",
          rationale: "消费失败转入死信队列",
          evidence: [],
          assertion_origin: "explicit_human",
          certification: "certified",
          lifecycle: "active",
          direction: "outgoing",
          peer_id: "c-dlq",
          peer_name: "死信队列",
          relation_display_name: "依赖",
        },
        {
          id: "r2",
          source_id: "c-kafka",
          target_id: "c-zk",
          relation_type: "RELATED_TO",
          rationale: "历史版本依赖协调服务",
          evidence: [],
          assertion_origin: "explicit_human",
          certification: "certified",
          lifecycle: "active",
          direction: "outgoing",
          peer_id: "c-zk",
          peer_name: "ZooKeeper",
          relation_display_name: "相关",
        },
      ] as ConceptDetailResponse["relations"],
    };
    client.setQueryData(queryKeys.conceptDetail("c-kafka"), readingDetail);

    const cardHtml = renderWithQueryClient(
      client,
      <DocumentConceptReadingCard
        kind="certified"
        conceptId="c-kafka"
        lines={[3, 12]}
        activeLineIndex={0}
        docCertifiedEntityById={
          new Map([
            ["c-kafka", { entityKey: "certified::c-kafka", colorIndex: 1, name: "Apache Kafka" }],
            ["c-dlq", { entityKey: "certified::c-dlq", colorIndex: 0, name: "死信队列" }],
          ])
        }
        onJumpLineIndex={() => undefined}
        onSelectPeerConcept={() => undefined}
        onOpenEditDrawer={() => undefined}
        onOpenFullConcept={() => undefined}
        onOpenInGraph={() => undefined}
      />,
    );

    // ADR-098：定位跳转器紧凑化「第 i / N 处」
    expect(cardHtml).toContain("第 1 / 2 处");
    expect(cardHtml).toContain("高吞吐分布式消息系统。");
    expect(cardHtml).toContain("同文关系");
    expect(cardHtml).toContain("死信队列");
    expect(cardHtml).toContain("另有 1 条跨文档关系");
    expect(cardHtml).toContain('data-testid="btn-reading-card-crossdoc-graph"');
    expect(cardHtml).not.toContain("·");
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

    expect(docHtml).toContain('data-testid="document-source-tags"');
    expect(docHtml).toContain("#架构实践");
    expect(docHtml).toContain("#消息队列");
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

  it("enforces copy & hierarchy norms: TopBar dedup, path-first SidePanel, grouped concepts sorted by L<n>, and no redundant H1 path subtitle", () => {
    // 1. AppTopBar omits redundant library Tag when libraryName === "cheeses"
    const client = createStaticQueryClient();
    const docId = "doc-norm-1";
    client.setQueryData(
      queryKeys.documentDetail(docId),
      buildDocumentDetail({
        documentId: docId,
        contentMarkdown: "# Kafka 实践笔记\n行2 [[Redis]]\n行3\n行4 [[Apache Kafka]]",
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

    const html = renderWithQueryClient(
      client,
      <DocumentDetailView
        documentId={docId}
        libraryName="cheeses"
        onOpenCertifiedConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOverview={() => undefined}
      />,
    );

    // Unified Obsidian jump button appears BEFORE 本文概念 inside SidePanel, without repeating raw path text
    const pathLinkIdx = html.indexOf('data-testid="btn-open-obsidian"');
    const conceptsIdx = html.indexOf('data-testid="document-mentioned-concepts"');
    expect(pathLinkIdx).toBeGreaterThan(-1);
    expect(conceptsIdx).toBeGreaterThan(pathLinkIdx);
    expect(html).toContain(">Obsidian<");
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
