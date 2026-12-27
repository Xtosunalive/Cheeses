// @vitest-environment happy-dom
import { ActiveExpansionCard } from "@/components/shell/ActiveExpansionCard";
import { AppTopBar } from "@/components/shell/AppTopBar";
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import { GraphCanvas } from "@/features/graph/GraphCanvas";
import { GraphView } from "@/features/graph/GraphView";
import { queryKeys } from "@/lib/query-keys";
import { summarizeRebuild, summarizeScanCleanup } from "@/lib/scan-summary";
import type { GraphEdge, GraphNode, GraphResponse, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createStaticQueryClient,
  renderWithQueryClient,
  setupDomShims,
} from "./helpers/ui-test-utils";

beforeAll(() => {
  setupDomShims();
});

afterEach(() => {
  cleanup();
});

function renderToStatic(node: ReactNode): string {
  return renderToStaticMarkup(node);
}

describe("SPEC shell, graph and toast-era notification contracts", () => {
  it("retired scan banners are replaced by Toast summaries that still distinguish ordinary docs, concept docs, moved docs and dangling relations", () => {
    const combined = summarizeScanCleanup({
      scanned_docs: 3,
      pending_count: 1,
      auto_removed_docs: ["notes/removed.md"],
      auto_removed_concepts: ["concepts/死信队列.md"],
      auto_moved_docs: [
        {
          from_path: "原语卡.md",
          to_path: "软件工程管理/原语卡.md",
        },
      ],
      auto_cleaned_relations: [
        {
          id: "r1",
          source_id: "c1",
          target_id: "c2",
          relation_type: "DEPENDS_ON",
          reason: "关联概念页已删除",
        },
      ],
    });

    expect(combined.level).toBe("warning");
    expect(combined.text).toContain("已自动移除 1 篇普通文档（notes/removed.md）");
    expect(combined.text).toContain("已同步移除 1 份概念文档（concepts/死信队列.md）");
    expect(combined.text).toContain(
      "已同步更新 1 篇移动的普通文档路径（原语卡.md → 软件工程管理/原语卡.md）",
    );
    expect(combined.text).toContain("已自动清理 1 条悬空关系");
    expect(combined.text).not.toContain("·");

    // Concept-only deletion notice still displays clearly even with 0 ordinary docs & 0 relations
    const conceptOnly = summarizeScanCleanup({
      scanned_docs: 0,
      pending_count: 0,
      auto_removed_docs: [],
      auto_removed_concepts: ["concepts/Apache-Kafka.md"],
      auto_moved_docs: [],
      auto_cleaned_relations: [],
    });
    expect(conceptOnly.text).toContain("已同步移除 1 份概念文档（concepts/Apache-Kafka.md）");
    expect(conceptOnly.text).not.toContain("普通文档");

    // Clean scan keeps the info-level summary
    const clean = summarizeScanCleanup({
      scanned_docs: 5,
      pending_count: 2,
      auto_removed_docs: [],
      auto_removed_concepts: [],
      auto_moved_docs: [],
      auto_cleaned_relations: [],
    });
    expect(clean.level).toBe("info");
    expect(clean.text).toBe("扫描完成：检查 5 篇普通文档，待确认概念 2 项");

    // Rebuild summaries follow the same rule
    const rebuild = summarizeRebuild({
      concepts_count: 12,
      relations_count: 7,
      documents_count: 30,
      auto_removed_concepts: [],
      auto_cleaned_relations: [],
    });
    expect(rebuild.level).toBe("info");
    expect(rebuild.text).toBe("索引重建完成：已加载 12 个概念、7 条关系、30 篇普通文档");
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
    const minimalHtml = renderToStatic(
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
    const richHtml = renderToStatic(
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
    // ADR-082/083：出处单行元信息，右侧「行号 · N处」为 gap-1 紧凑排布（分隔为元素非空格）
    expect(richHtml).toContain("L12");
    expect(richHtml).toContain("2处");
    expect(richHtml).toContain('data-testid="graph-focus-node"');
    expect(richHtml).not.toContain("共 2 处");

    // When already focused on center node, hide 聚焦 1 跳 button
    const focusedCardHtml = renderToStatic(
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
    const html = renderToStatic(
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
    expect(html).toContain('data-selected="true"');
    expect(html).toContain(
      'data-node-id="n2" data-node-name="死信队列" data-is-center="false" data-dimmed="false"',
    );
    expect(html).toContain(
      'data-node-id="n3" data-node-name="独立孤立概念" data-is-center="false" data-dimmed="true"',
    );
    // 选中节点采用黑白反转高对比（fill=colorPrimary，文字 fill=colorBgContainer）
    const selectedNodeSection = html.slice(html.indexOf('data-node-id="n1"'));
    const rectFill = selectedNodeSection.match(/<rect[^>]*fill="([^"]+)"/)?.[1];
    const textFill = selectedNodeSection.match(/<text[^>]*fill="([^"]+)"/)?.[1];
    expect(rectFill).toBeTruthy();
    expect(textFill).toBeTruthy();
    expect(rectFill).not.toBe(textFill);
  });

  it("ConceptsOverview v1.2 renders the capsule control bar and group-card grid with mini cards (no metric strips, no status text, no 更多 N 个)", () => {
    const client = createStaticQueryClient();
    const makeCard = (
      id: string,
      name: string,
      overrides?: Partial<ListConceptsResponse["items"][number]>,
    ): ListConceptsResponse["items"][number] => ({
      id,
      name,
      aliases: [],
      summary: `${name} 简介`,
      key_points_preview: ["要点甲", "要点乙"],
      tags: ["消息队列"],
      certification: "certified",
      format_status: "valid",
      properties_count: 2,
      relations_count: 1,
      evidence_count: 2,
      has_drifted_source: false,
      note_path: `concepts/${id}.md`,
      ...overrides,
    });
    const dirCards = [
      makeCard("c-1", "Apache Kafka"),
      makeCard("c-2", "死信队列"),
      makeCard("c-3", "消息幂等"),
      makeCard("c-4", "顺序写盘"),
      makeCard("c-5", "零拷贝"),
    ];
    const pendingCards = [
      makeCard("p-1", "数据编织", {
        certification: "pending" as const,
        pending_key: "pk-1",
        first_evidence_excerpt: "摘录内容",
      }),
      makeCard("p-2", "数据血缘", {
        certification: "pending" as const,
        pending_key: "pk-2",
      }),
    ];
    const listRes: ListConceptsResponse = {
      items: [...dirCards, ...pendingCards],
      groups: [
        {
          key: "notes/安全",
          label: "notes/安全",
          count: 5,
          items: dirCards,
          jump: { kind: "dir", dir_prefix: "notes/安全" },
        },
        {
          key: "未归域",
          label: "未归域",
          count: 2,
          items: pendingCards,
        },
      ],
      counts: {
        all: 7,
        certified: 5,
        pending: 2,
        invalid: 0,
      },
      tags: ["消息队列"],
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
        onJumpTarget={() => undefined}
      />,
    );

    // 吸顶胶囊控制舱：搜索 placeholder 对齐实际匹配面，分组视角下拉显示当前项
    expect(html).toContain("搜索名称、别名、简介、要点、标签或摘录");
    expect(html).toContain('data-testid="concept-search-input"');
    expect(html).toContain('data-testid="concept-tag-filter"');
    expect(html).toContain('data-testid="concept-group-switcher"');
    // v3.5 M32（ADR-110 ①②）：触发器前带「分组」字样、不再标「（默认）」；
    // 工具条右端收敛为「治理 ▾」+ 纯图标主操作，概念类型 / 别名词典入口不在工具条
    expect(html).toContain("分组");
    expect(html).toContain("按知识域");
    expect(html).not.toContain("按知识域（默认）");
    expect(html).toContain('data-testid="btn-create-concept"');
    expect(html).not.toContain('data-testid="btn-open-concept-types-drawer"');
    expect(html).not.toContain('data-testid="btn-open-alias-glossary-drawer"');

    // 组卡：组名 + 计数药丸（总量唯一承担者）+ jump 按钮（无 jump 组不渲染）+ ≤3 张小卡
    expect(html).toContain('data-testid="concept-group-card" data-group-key="notes/安全"');
    expect(html.match(/data-testid="concept-group-card"/g)?.length).toBe(2);
    expect(html).toContain('data-testid="concept-group-count"');
    // 计数药丸一律裸数字（用户裁决 2026-12-05）
    expect(html).toContain(">5</span>");
    expect(html.match(/data-testid="concept-group-jump"/g)?.length).toBe(1);
    expect(html).toContain('aria-label="在文档库中打开目录"');
    expect(html.match(/data-testid="concept-card"/g)?.length).toBe(5);
    expect(html).not.toContain("更多");
    expect(html).not.toContain('data-testid="concept-group-segmented"');

    // 旧完整卡四格指标条整链退役；小卡无状态文字（文案仅由状态灯 title/aria 承载）
    expect(html).not.toContain('data-testid="concept-card-metrics"');
    expect(html).not.toContain('data-testid="concept-card-status"');
    expect(html).not.toMatch(/aria-label="已确认"[^>]*>已确认</);
    expect(html).toContain('title="待确认"');
  });

  it("AppTopBar retires the sync icon and the fake search input (ADR-054① + ADR-068 ⑨): icon-only ⌘K trigger and theme toggle remain", () => {
    const client = createStaticQueryClient();
    client.setQueryData(queryKeys.systemStatus, {
      library_name: "cheeses",
      ontology_version: 1,
      last_synced_at: "2026-12-03T09:30:00Z",
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 3,
        drifted_docs: 0,
        concepts: 2,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 1,
      },
      recent_sync_events: [],
      load_error: null,
    });

    const sameNameBar = renderWithQueryClient(
      client,
      <AppTopBar
        libraryName="cheeses"
        breadcrumbs={[{ label: "文档库" }, { label: "kafka.md" }]}
        onBrandClick={() => undefined}
        onOpenGlobalSearch={() => undefined}
        themeMode="system"
        resolvedDark={false}
        onToggleTheme={() => undefined}
      />,
    );
    expect(sameNameBar.match(/cheeses/g)?.length).toBe(1);
    // v1.2：假输入框整块退役，替换为 Search 纯图标按钮（aria-label「搜索」）
    expect(sameNameBar).toContain('data-testid="global-search-trigger"');
    expect(sameNameBar).toContain('aria-label="搜索"');
    expect(sameNameBar).toMatch(/lucide-search/);
    expect(sameNameBar).not.toContain("搜索概念、属性、文档…");
    expect(sameNameBar).not.toContain('data-testid="global-search-trigger-box"');
    expect(sameNameBar).toContain('data-testid="action-toggle-theme"');

    // ADR-054①：同步图标正式退役删除——0 同步触发器、顶栏 0 同步 testid 前缀残留；
    // 手动扫描/重建按钮同样不在（兜底维护收口进设置页统一流水卡）
    expect(sameNameBar).not.toContain('data-testid="sync-capsule-trigger"');
    expect(sameNameBar).not.toContain('data-testid="action-scan-library"');
    expect(sameNameBar).not.toContain('data-testid="action-rebuild-index"');
    expect(sameNameBar).not.toContain("自动同步中");
    expect(sameNameBar).not.toMatch(/data-testid="sync-/);
  });

  it("GraphView places ActiveExpansionCard below the top filter bar (top-[68px]) and zoom controls update viewport scale", () => {
    const client = createStaticQueryClient();
    const certifiedList: ListConceptsResponse = {
      items: [
        {
          id: "c-kafka",
          name: "Apache Kafka",
          aliases: ["Kafka"],
          summary: "高吞吐分布式消息系统",
          key_points_preview: ["顺序写盘"],
          tags: ["消息队列"],
          certification: "certified",
          format_status: "valid",
          properties_count: 0,
          relations_count: 1,
          evidence_count: 0,
          has_drifted_source: false,
          note_path: "concepts/Apache-Kafka.md",
        },
      ],
      groups: [],
      counts: { all: 1, certified: 1, pending: 0, invalid: 0 },
      tags: ["消息队列"],
    };
    const graphData: GraphResponse = {
      center_id: null,
      nodes: [
        {
          id: "c-kafka",
          name: "Apache Kafka",
          aliases: ["Kafka"],
          summary: "高吞吐分布式消息系统",
          key_points: ["顺序写盘"],
          properties: {},
          tags: ["消息队列"],
          note_path: "concepts/Apache-Kafka.md",
          evidence_count: 0,
        },
        {
          id: "c-dlq",
          name: "死信队列",
          aliases: [],
          summary: "失败消息兜底队列",
          key_points: [],
          properties: {},
          tags: [],
          note_path: "concepts/死信队列.md",
          evidence_count: 0,
        },
      ],
      edges: [
        {
          id: "e-1",
          source_id: "c-kafka",
          target_id: "c-dlq",
          relation_type: "DEPENDS_ON",
          relation_display_name: "依赖",
          rationale: "消费失败转入死信队列",
        },
      ],
    };
    client.setQueryData(queryKeys.concepts({ status: "certified" }), certifiedList);
    client.setQueryData(
      queryKeys.graph({ center_id: undefined, relation_type: undefined }),
      graphData,
    );

    render(
      <QueryClientProvider client={client}>
        <GraphView
          libraryName="demo-vault"
          onUpdateGraphRoute={vi.fn()}
          onOpenConcept={vi.fn()}
          onOpenDocument={vi.fn()}
          onGoToConcepts={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // 选中节点打开详情卡：定位容器位于 top-[68px] right-4（与顶部胶囊工具栏垂直错开，不遮挡缩放按钮）
    const nodeEl = document.querySelector('[data-testid="graph-node"][data-node-id="c-kafka"]');
    expect(nodeEl).not.toBeNull();
    fireEvent.click(nodeEl!);

    const expansionCard = screen.getByTestId("graph-expansion-card");
    const expansionContainer = expansionCard.parentElement;
    expect(expansionContainer).not.toBeNull();
    expect(expansionContainer?.className).toContain("top-[68px]");
    expect(expansionContainer?.className).toContain("right-4");
    expect(expansionContainer?.className).toContain("max-h-[calc(100%-84px)]");
    expect(expansionContainer?.className).toContain("overflow-y-auto");
    expect(screen.getByTestId("graph-filter-bar").className).not.toContain("top-[68px]");

    // 放大 / 缩小 / 复位按钮正常触发画布缩放变换
    const getViewportGroup = () => {
      const svg = screen.getByTestId("graph-svg");
      return Array.from(svg.children).find((el) => el.tagName.toLowerCase() === "g");
    };
    expect(getViewportGroup()?.getAttribute("transform")).toBeNull();

    const zoomInBtn = screen.getByTestId("graph-zoom-in");
    const zoomOutBtn = screen.getByTestId("graph-zoom-out");
    const zoomResetBtn = screen.getByTestId("graph-zoom-reset");
    expect(zoomResetBtn).toHaveProperty("disabled", true);

    fireEvent.click(zoomInBtn);
    expect(getViewportGroup()?.getAttribute("transform")).toContain("scale(1.15)");
    expect(zoomResetBtn).toHaveProperty("disabled", false);

    fireEvent.click(zoomOutBtn);
    fireEvent.click(zoomOutBtn);
    expect(getViewportGroup()?.getAttribute("transform")).toContain("scale(0.85)");

    fireEvent.click(zoomResetBtn);
    expect(getViewportGroup()?.getAttribute("transform")).toBeNull();
    expect(zoomResetBtn).toHaveProperty("disabled", true);
  });
});
