import { App } from "@/App";
import { ActiveExpansionCard } from "@/components/shell/ActiveExpansionCard";
import { AppTopBar } from "@/components/shell/AppTopBar";
import { CleanupNoticeBanner } from "@/components/shell/CleanupNoticeBanner";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { ConceptsOverview } from "@/features/concepts/ConceptsOverview";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { DocumentConceptReadingCard } from "@/features/documents/DocumentConceptReadingCard";
import { DocumentDetailView } from "@/features/documents/DocumentDetailView";
import { QuickCreateConceptForm } from "@/features/documents/QuickCreateConceptForm";
import { GraphCanvas } from "@/features/graph/GraphCanvas";
import { queryKeys } from "@/lib/query-keys";
import type {
  ConceptDetailResponse,
  DocumentDetailResponse,
  GraphEdge,
  GraphNode,
  ListConceptsResponse,
  PendingConceptDetailResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

function renderWithQueryClient(client: QueryClient, node: ReactNode): string {
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function createStaticQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
}

describe("SPEC ui-contract.test.tsx (button mutual exclusion, anti-fake-zero load_error, concept vs ordinary doc banner)", () => {
  it("pending detail view hides 保存 and renders only 确认并落盘 + 忽略", () => {
    const client = createStaticQueryClient();
    const pendingKey = "死信队列";
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: pendingKey,
      name: "死信队列",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:abc",
          locator: "L12",
          excerpt: "生产环境搭配 [[死信队列]] 隔离消费失败消息。",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    client.setQueryData(queryKeys.pendingConceptDetail(pendingKey), pendingDetail);

    const html = renderWithQueryClient(
      client,
      <PendingConceptDetail
        pendingKey={pendingKey}
        onConfirmed={() => undefined}
        onRejected={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="btn-confirm-concept"');
    expect(html).toContain("确认并落盘");
    expect(html).toContain('data-testid="btn-reject-concept"');
    expect(html).toContain("忽略");
    expect(html).not.toContain('data-testid="btn-save-concept"');
    expect(html).not.toContain("删除概念");
    expect(html).not.toContain("·");
  });

  it("certified detail view shows 保存 and hides 确认并落盘, 忽略, and 删除概念", () => {
    const client = createStaticQueryClient();
    const conceptId = "c0000001-0000-4000-8000-000000000001";
    const detail: ConceptDetailResponse = {
      concept: {
        id: conceptId,
        domain_ids: ["d0000001-0000-4000-8000-000000000001"],
        name: "Apache Kafka",
        aliases: ["Kafka"],
        summary: "高吞吐分布式消息系统。",
        key_points: ["顺序写盘与零拷贝"],
        properties: { 通信协议: "TCP" },
        tags: ["消息队列"],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/Apache-Kafka.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:deadbeef",
      free_body_markdown: "## 说明与思考\n自由正文只读预览。",
      relations: [],
      evidence: [],
      all_sources_removed: false,
    };
    client.setQueryData(queryKeys.conceptDetail(conceptId), detail);

    const html = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        conceptId={conceptId}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToList={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="btn-save-concept"');
    expect(html).toContain("保存");
    expect(html).not.toContain('data-testid="btn-confirm-concept"');
    expect(html).not.toContain('data-testid="btn-reject-concept"');
    expect(html).not.toContain("确认并落盘");
    expect(html).not.toContain("删除概念");
    expect(html).not.toContain("·");
  });

  it("never masquerades as an empty 0-item library when system status reports a non-empty load_error (AC-R7-01)", () => {
    const client = createStaticQueryClient();
    const errorStatus: SystemStatusResponse = {
      library_name: "broken-vault",
      ontology_version: 1,
      last_scanned_at: null,
      counts: {
        docs: 0,
        drifted_docs: 0,
        concepts: 0,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      load_error: "ontology.yaml 规范版本不受支持（仅支持 1.0）。",
    };
    client.setQueryData(queryKeys.systemStatus, errorStatus);

    const errorHtml = renderWithQueryClient(client, <App />);
    expect(errorHtml).toContain('data-testid="load-error-state"');
    expect(errorHtml).toContain("知识库读取异常");
    expect(errorHtml).toContain("ontology.yaml 规范版本不受支持");
    expect(errorHtml).not.toContain('data-testid="empty-library-state"');
    expect(errorHtml).not.toContain("开始构建个人知识本体");

    // Contrast: when load_error is null and all counts are 0, render EmptyLibraryState cleanly
    const emptyClient = createStaticQueryClient();
    emptyClient.setQueryData(queryKeys.systemStatus, {
      ...errorStatus,
      load_error: null,
    } satisfies SystemStatusResponse);
    const emptyHtml = renderWithQueryClient(emptyClient, <App />);
    expect(emptyHtml).toContain('data-testid="empty-library-state"');
    expect(emptyHtml).not.toContain('data-testid="load-error-state"');
  });

  it("CleanupNoticeBanner clearly distinguishes ordinary documents, concept documents, moved documents, and dangling relations", () => {
    const combinedHtml = renderToStaticMarkup(
      <CleanupNoticeBanner
        notice={{
          autoRemovedDocs: ["notes/removed.md"],
          autoRemovedConcepts: ["concepts/死信队列.md"],
          autoMovedDocs: [
            {
              from_path: "原语卡.md",
              to_path: "软件工程管理/原语卡.md",
            },
          ],
          autoCleanedRelations: [
            {
              id: "r1",
              source_id: "c1",
              target_id: "c2",
              relation_type: "DEPENDS_ON",
              reason: "关联概念页已删除",
            },
          ],
        }}
        onDismiss={() => undefined}
      />,
    );

    expect(combinedHtml).toContain("已自动移除 1 篇普通文档（notes/removed.md）");
    expect(combinedHtml).toContain("已同步移除 1 份概念文档（concepts/死信队列.md）");
    expect(combinedHtml).toContain(
      "已同步更新 1 篇移动的普通文档路径（原语卡.md → 软件工程管理/原语卡.md）",
    );
    expect(combinedHtml).toContain("已自动清理 1 条悬空关系");
    expect(combinedHtml).not.toContain("·");

    // Concept-only deletion notice still displays clearly even with 0 ordinary docs & 0 relations
    const conceptOnlyHtml = renderToStaticMarkup(
      <CleanupNoticeBanner
        notice={{
          autoRemovedDocs: [],
          autoRemovedConcepts: ["concepts/Apache-Kafka.md"],
          autoCleanedRelations: [],
        }}
        onDismiss={() => undefined}
      />,
    );
    expect(conceptOnlyHtml).toContain("已同步移除 1 份概念文档（concepts/Apache-Kafka.md）");
    expect(conceptOnlyHtml).not.toContain("普通文档");
  });

  it("DocumentDetailView places 本文概念 inside right SidePanel (pending first) instead of bottom of main article", () => {
    const client = createStaticQueryClient();
    const docId = "doc-side-panel-1";
    const docDetail: DocumentDetailResponse = {
      document: {
        id: docId,
        relative_path: "notes/kafka.md",
        title: "Kafka 实践笔记",
        acknowledged_hash: "sha256:111",
        content_hash: "sha256:111",
        status: "synced",
        ingested_at: "2026-12-02T00:00:00Z",
        acknowledged_at: "2026-12-02T00:00:00Z",
      },
      content_markdown: "# Kafka 实践笔记\n使用 [[Apache Kafka]] 与 [[死信队列]]。",
      wikilinks: [],
      mentioned_concepts: [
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
    };
    client.setQueryData(queryKeys.documentDetail(docId), docDetail);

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

  it("ActiveExpansionCard shows tiered properties (hide on 0, fold >3), single-line evidence, and omits redundant certified badge", () => {
    const baseNode: GraphNode = {
      id: "c-kafka",
      name: "Apache Kafka",
      aliases: ["Kafka"],
      summary: "高吞吐分布式消息系统。",
      key_points: ["顺序写盘", "分区并发"],
      properties: {},
      tags: ["消息队列"],
      note_path: "concepts/Apache-Kafka.md",
      evidence_count: 0,
    };

    // 0 properties & 0 evidence -> both blocks omitted cleanly
    const minimalHtml = renderToStaticMarkup(
      <ActiveExpansionCard
        target={{ kind: "node", node: baseNode }}
        libraryName="demo-vault"
        onClose={() => undefined}
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onFocusNode={() => undefined}
      />,
    );
    expect(minimalHtml).not.toContain('data-testid="expansion-node-properties"');
    expect(minimalHtml).not.toContain('data-testid="expansion-node-evidence"');
    expect(minimalHtml).not.toContain("已确认");
    expect(minimalHtml).not.toContain("·");

    // 4 properties + 2 evidences -> first 3 properties shown, overflow toggle shown, single-line source link shown
    const richHtml = renderToStaticMarkup(
      <ActiveExpansionCard
        target={{
          kind: "node",
          node: {
            ...baseNode,
            properties: {
              通信协议: "TCP",
              保留期: "7 天",
              副本数: 3,
              压缩方式: "LZ4",
            },
            evidence_count: 2,
            first_evidence: {
              document_id: "doc-1",
              relative_path: "notes/kafka.md",
              locator: "L12",
              source_exists: true,
            },
          },
        }}
        libraryName="demo-vault"
        onClose={() => undefined}
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onFocusNode={() => undefined}
      />,
    );
    expect(richHtml).toContain('data-testid="expansion-node-properties"');
    expect(richHtml).toContain("属性（4）");
    expect(richHtml).toContain("通信协议");
    expect(richHtml).toContain("TCP");
    expect(richHtml).toContain("展开其余 1 项");
    expect(richHtml).not.toContain("压缩方式");
    expect(richHtml).toContain('data-testid="expansion-open-source-doc"');
    expect(richHtml).toContain("notes/kafka.md");
    expect(richHtml).toContain("共 2 处");
    expect(richHtml).toContain('data-testid="graph-focus-node"');
    expect(richHtml).not.toContain("·");

    // When already focused on center node, hide 聚焦 1 跳 button
    const focusedCardHtml = renderToStaticMarkup(
      <ActiveExpansionCard
        target={{ kind: "node", node: baseNode }}
        libraryName="demo-vault"
        isFocusedCenter
        onClose={() => undefined}
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onFocusNode={() => undefined}
      />,
    );
    expect(focusedCardHtml).not.toContain('data-testid="graph-focus-node"');
  });

  it("GraphCanvas full-graph mode renders all nodes/edges and softly dims unrelated nodes on selection", () => {
    const makeNode = (id: string, name: string): GraphNode => ({
      id,
      name,
      aliases: [],
      summary: `${name} 简介`,
      key_points: ["要点 1"],
      properties: {},
      tags: [],
      note_path: `concepts/${id}.md`,
      evidence_count: 0,
    });

    const nodes = [
      makeNode("n1", "Apache Kafka"),
      makeNode("n2", "死信队列"),
      makeNode("n3", "独立孤立概念"),
    ];
    const edges: GraphEdge[] = [
      {
        id: "e1",
        source_id: "n1",
        target_id: "n2",
        relation_type: "DEPENDS_ON",
        relation_display_name: "依赖",
        rationale: "失败消息转入死信队列",
      },
    ];

    // Full graph with n1 selected -> n1 & n2 stay highlighted (data-dimmed="false"), isolated n3 dims ("true")
    const html = renderToStaticMarkup(
      <GraphCanvas
        centerId={null}
        nodes={nodes}
        edges={edges}
        selectedNodeId="n1"
        selectedEdgeId={null}
        onSelectNode={() => undefined}
        onSelectEdge={() => undefined}
        onBackgroundClick={() => undefined}
      />,
    );
    expect(html).toContain('data-graph-mode="full"');
    expect(html).toContain("暂无显式关系的概念");
    expect(html).toContain(
      'data-node-id="n1" data-node-name="Apache Kafka" data-is-center="false" data-dimmed="false"',
    );
    expect(html).toContain(
      'data-node-id="n2" data-node-name="死信队列" data-is-center="false" data-dimmed="false"',
    );
    expect(html).toContain(
      'data-node-id="n3" data-node-name="独立孤立概念" data-is-center="false" data-dimmed="true"',
    );
  });

  it("ConceptsOverview renders auto-ontology 4-column structured metrics cards without middle-dot separators (0.1.4)", () => {
    const client = createStaticQueryClient();
    const listRes: ListConceptsResponse = {
      items: [
        {
          id: "c-kafka",
          name: "Apache Kafka",
          aliases: ["Kafka"],
          summary: "高吞吐分布式消息系统。",
          key_points_preview: ["顺序写盘", "零拷贝", "分区并发"],
          tags: ["消息队列", "分布式"],
          certification: "certified",
          format_status: "valid",
          properties_count: 2,
          relations_count: 1,
          evidence_count: 2,
          has_drifted_source: false,
          note_path: "concepts/Apache-Kafka.md",
        },
      ],
      counts: {
        all: 1,
        certified: 1,
        pending: 0,
        invalid: 0,
      },
      tags: ["消息队列", "分布式"],
    };
    client.setQueryData(
      queryKeys.concepts({ status: "all", tag: undefined, q: undefined }),
      listRes,
    );

    const html = renderWithQueryClient(
      client,
      <ConceptsOverview
        onOpenCertified={() => undefined}
        onOpenPending={() => undefined}
        onOpenCreateConcept={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="concept-card"');
    expect(html).toContain("Apache Kafka");
    expect(html).toContain("核心要点");
    expect(html).toContain("自由属性");
    expect(html).toContain("关联关系");
    expect(html).toContain("来源出处");
    expect(html).not.toContain("·");
  });

  it("drawer mode in PendingConceptDetail and CertifiedConceptDetail preserves strict button mutual exclusion (0.1.4)", () => {
    const client = createStaticQueryClient();
    const pendingKey = "死信队列";
    client.setQueryData(queryKeys.pendingConceptDetail(pendingKey), {
      pending_key: pendingKey,
      name: "死信队列",
      certification: "pending",
      evidence: [],
    } satisfies PendingConceptDetailResponse);

    const pendingDrawerHtml = renderWithQueryClient(
      client,
      <PendingConceptDetail
        mode="drawer"
        pendingKey={pendingKey}
        onConfirmed={() => undefined}
        onRejected={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );
    expect(pendingDrawerHtml).toContain('data-testid="btn-confirm-concept"');
    expect(pendingDrawerHtml).toContain('data-testid="btn-reject-concept"');
    expect(pendingDrawerHtml).not.toContain('data-testid="btn-save-concept"');
    expect(pendingDrawerHtml).not.toContain('data-testid="side-panel"');

    const conceptId = "c0000001-0000-4000-8000-000000000001";
    client.setQueryData(queryKeys.conceptDetail(conceptId), {
      concept: {
        id: conceptId,
        domain_ids: ["d0000001-0000-4000-8000-000000000001"],
        name: "Apache Kafka",
        aliases: ["Kafka"],
        summary: "高吞吐分布式消息系统。",
        key_points: ["顺序写盘与零拷贝"],
        properties: { 通信协议: "TCP" },
        tags: ["消息队列"],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/Apache-Kafka.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:deadbeef",
      free_body_markdown: "",
      relations: [],
      evidence: [],
      all_sources_removed: false,
    } satisfies ConceptDetailResponse);

    const certifiedDrawerHtml = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        mode="drawer"
        conceptId={conceptId}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToList={() => undefined}
      />,
    );
    expect(certifiedDrawerHtml).toContain('data-testid="btn-save-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="btn-confirm-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="btn-reject-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="side-panel"');
  });

  it("DocumentDetailView assigns distinct colors per concept while sharing color across aliases, and DocumentConceptReadingCard separates in-doc vs cross-doc relations (0.1.5)", () => {
    const client = createStaticQueryClient();
    const docId = "doc-color-1";
    client.setQueryData(queryKeys.documentDetail(docId), {
      document: {
        id: docId,
        relative_path: "notes/kafka.md",
        title: "Kafka 实践笔记",
        acknowledged_hash: "sha256:111",
        content_hash: "sha256:111",
        status: "synced",
        ingested_at: "2026-12-02T00:00:00Z",
        acknowledged_at: "2026-12-02T00:00:00Z",
      },
      content_markdown: "采用 [[Apache Kafka]] 配合 [[死信队列]]，并别名引用 [[Kafka]]。",
      wikilinks: [],
      mentioned_concepts: [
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
    } satisfies DocumentDetailResponse);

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
    const kafkaColorMatches = docHtml.match(
      /data-concept-key="certified::c-kafka" data-color-index="1"/g,
    );
    // Sidebar row + [[Apache Kafka]] + [[Kafka]] = 3 matches with identical colorIndex 1
    expect(kafkaColorMatches?.length).toBe(3);

    // Inline Reading Card separates in-doc relations from cross-doc relations
    client.setQueryData(queryKeys.conceptDetail("c-kafka"), {
      concept: {
        id: "c-kafka",
        domain_ids: ["d1"],
        name: "Apache Kafka",
        aliases: ["Kafka"],
        summary: "高吞吐分布式消息系统。",
        key_points: ["顺序写盘", "零拷贝传输"],
        properties: { 通信协议: "TCP" },
        tags: ["消息队列"],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/Apache-Kafka.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:abc",
      free_body_markdown: "",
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
      ],
      evidence: [],
      all_sources_removed: false,
    } satisfies ConceptDetailResponse);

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

    expect(cardHtml).toContain("全文出现 2 处");
    expect(cardHtml).toContain("高吞吐分布式消息系统。");
    expect(cardHtml).toContain("与本文其他概念的关系（1）");
    expect(cardHtml).toContain("死信队列");
    expect(cardHtml).toContain("另有 1 条跨文档关系");
    expect(cardHtml).toContain('data-testid="btn-reading-card-crossdoc-graph"');
    expect(cardHtml).not.toContain("·");
  });

  it("DocumentDetailView renders source_tags and highlights evidence-linked plain-text concepts; QuickCreateConceptForm shows suggested source tags (0.1.6)", () => {
    const client = createStaticQueryClient();
    const docId = "doc-evidence-1";
    client.setQueryData(queryKeys.documentDetail(docId), {
      document: {
        id: docId,
        relative_path: "notes/kafka.md",
        title: "Kafka 实践笔记",
        acknowledged_hash: "sha256:111",
        content_hash: "sha256:111",
        status: "synced",
        ingested_at: "2026-12-02T00:00:00Z",
        acknowledged_at: "2026-12-02T00:00:00Z",
      },
      content_markdown: "# Kafka 实践笔记\n排查吞吐瓶颈时需区分顺序写压力。 #架构实践",
      wikilinks: [],
      mentioned_concepts: [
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
      source_tags: ["架构实践", "消息队列"],
    } satisfies DocumentDetailResponse);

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

  it("enforces 0.1.7 copy & hierarchy norms: TopBar dedup, path-first SidePanel, grouped concepts sorted by L<n>, and no redundant H1 path subtitle", () => {
    // 1. AppTopBar omits redundant library Tag when libraryName === "cheeses"
    const sameNameBar = renderToStaticMarkup(
      <AppTopBar
        libraryName="cheeses"
        breadcrumbs={[{ label: "文档库" }, { label: "kafka.md" }]}
        onBrandClick={() => undefined}
        onScanLibrary={() => undefined}
        onRebuildIndex={() => undefined}
        isScanning={false}
        isRebuilding={false}
        themeMode="system"
        resolvedDark={false}
        onToggleTheme={() => undefined}
      />,
    );
    expect(sameNameBar.match(/cheeses/g)?.length).toBe(1);

    // 2. DocumentDetailView puts local path link BEFORE 本文概念, removes H1 subtitle path,
    // groups status at group header, sorts by line ascending, and uses L<n> locator format
    const client = createStaticQueryClient();
    const docId = "doc-norm-1";
    client.setQueryData(queryKeys.documentDetail(docId), {
      document: {
        id: docId,
        relative_path: "notes/kafka.md",
        title: "Kafka 实践笔记",
        acknowledged_hash: "sha256:111",
        content_hash: "sha256:111",
        status: "synced",
        ingested_at: "2026-12-02T00:00:00Z",
        acknowledged_at: "2026-12-02T00:00:00Z",
      },
      content_markdown: "# Kafka 实践笔记\n行2 [[Redis]]\n行3\n行4 [[Apache Kafka]]",
      wikilinks: [],
      mentioned_concepts: [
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
    } satisfies DocumentDetailResponse);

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
    // Status badge appears ONCE on group header, NOT repeated per card
    expect(html.match(/已确认/g)?.length).toBe(1);
  });
});
