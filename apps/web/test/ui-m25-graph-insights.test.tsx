// @vitest-environment happy-dom
import { GraphView } from "@/features/graph/GraphView";
import { apiClient } from "@/lib/api-client";
import type { GraphComponentsResponse, GraphResponse, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  apiClient: {
    listConcepts: vi.fn(),
    getGraph: vi.fn(),
    fetchGraphComponents: vi.fn(),
    fetchFarClusterHints: vi.fn(),
  },
}));

function makeNode(id: string, name: string): GraphResponse["nodes"][number] {
  return {
    id,
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points: [],
    properties: {},
    tags: [],
    note_path: `concepts/${id}.md`,
    evidence_count: 1,
  };
}

const NODE_A = makeNode("c-kafka", "Kafka");
const NODE_B = makeNode("c-flink", "Flink");
const NODE_C = makeNode("c-mq", "消息队列");

const GRAPH_RESPONSE: GraphResponse = {
  center_id: null,
  nodes: [NODE_A, NODE_B, NODE_C],
  edges: [
    {
      id: "r-1",
      source_id: "c-kafka",
      target_id: "c-mq",
      relation_type: "RELATED_TO",
      relation_display_name: "一般相关",
      rationale: "同文档共现",
    },
    {
      id: "r-2",
      source_id: "c-flink",
      target_id: "c-mq",
      relation_type: "RELATED_TO",
      relation_display_name: "一般相关",
      rationale: "同文档共现",
    },
  ],
};

const COMPONENTS_RESPONSE: GraphComponentsResponse = {
  components: [
    { component_id: 1, size: 3, concept_ids: ["c-kafka", "c-flink", "c-mq"], is_largest: true },
    { component_id: 2, size: 2, concept_ids: ["c-kafka", "c-mq"], is_largest: false },
  ],
  component_count: 2,
  largest_size: 3,
  scanned_at: "2026-12-09T00:00:00Z",
};

const FAR_HINTS_RESPONSE = {
  items: [
    {
      left_concept_id: "c-kafka",
      left_name: "Kafka",
      right_concept_id: "c-flink",
      right_name: "Flink",
      shortest_path_hops: 5,
    },
  ],
  total: 1,
  threshold_hops: 4,
  scanned_at: "2026-12-09T00:00:00Z",
};

const CERTIFIED_LIST: ListConceptsResponse = {
  items: [],
  groups: [],
  counts: { all: 3, pending: 0, certified: 3, invalid: 0 },
  tags: [],
};

function renderGraphView() {
  return render(
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <GraphView
        libraryName="demo-vault"
        onUpdateGraphRoute={vi.fn()}
        onOpenConcept={vi.fn()}
        onOpenDocument={vi.fn()}
        onGoToConcepts={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("M25 graph component highlight and far-cluster read-only hints", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.listConcepts).mockResolvedValue(CERTIFIED_LIST);
    vi.mocked(apiClient.getGraph).mockResolvedValue(GRAPH_RESPONSE);
    vi.mocked(apiClient.fetchGraphComponents).mockResolvedValue(COMPONENTS_RESPONSE);
    vi.mocked(apiClient.fetchFarClusterHints).mockResolvedValue(FAR_HINTS_RESPONSE);
  });

  afterEach(() => {
    cleanup();
  });

  it("lazily fetches components on graph open and dims non-member nodes when a component is selected", async () => {
    const user = userEvent.setup();
    renderGraphView();

    const svg = await screen.findByTestId("graph-svg");
    expect(apiClient.fetchGraphComponents).toHaveBeenCalled();

    // 无筛选：所有节点不降透明度（默认行为像素级等效）
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-kafka"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");

    const selectRoot = screen.getByTestId("graph-component-filter");
    await user.click(selectRoot.querySelector(".ant-select-selector") ?? selectRoot);
    // 返工轮 2 白话化：选项以「群组 N」呈现，选中组规模以裸数字随工具区展示
    await user.click(await screen.findByTitle("群组 1"));

    await waitFor(() => {
      expect(screen.getByTestId("graph-component-filter").getAttribute("data-selected-value")).toBe(
        "1",
      );
    });
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-kafka"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-flink"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-mq"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");

    // 选中群组 2（成员 c-kafka / c-mq）→ 非成员节点 c-flink 降透明度
    await user.click(selectRoot.querySelector(".ant-select-selector") ?? selectRoot);
    await user.click(await screen.findByTitle("群组 2"));
    await waitFor(() => {
      expect(
        svg
          .querySelector(`[data-testid="graph-node"][data-node-id="c-flink"]`)
          ?.getAttribute("data-dimmed"),
      ).toBe("true");
    });
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-kafka"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-mq"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    // 成员两端间的边保持原样；非成员两端间的边一并降透明度
    expect(
      svg
        .querySelector(`[data-testid="graph-edge"][data-edge-id="r-1"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-edge"][data-edge-id="r-2"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("true");
  });

  it("shows far-cluster hints as a read-only list with zero connect-assertion wording and highlights both ends", async () => {
    const user = userEvent.setup();
    renderGraphView();
    const svg = await screen.findByTestId("graph-svg");

    await user.click(screen.getByTestId("graph-far-cluster-button"));
    const panel = await screen.findByTestId("graph-far-cluster-panel");
    // 「A ↔ B」主文案 + 「N 跳」裸数字尾注（返工轮 2 去括号计数），纯只读呈现
    expect(panel.textContent).toContain("Kafka ↔ Flink");
    expect(panel.textContent).toContain("5 跳");
    // 文案严禁断言类措辞：不出现「应连接」「建议建立关系」「推荐」
    expect(panel.textContent).not.toContain("应连接");
    expect(panel.textContent).not.toContain("建议建立");
    expect(panel.textContent).not.toContain("推荐");

    // 点击提示对 → 画布同时高亮两端，其他节点降透明度
    await user.click(screen.getByTestId("graph-far-cluster-pair-c-kafka-c-flink"));
    await waitFor(() => {
      expect(
        svg
          .querySelector(`[data-testid="graph-node"][data-node-id="c-mq"]`)
          ?.getAttribute("data-dimmed"),
      ).toBe("true");
    });
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-kafka"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-flink"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
  });

  it("clears an active far-cluster pair on Escape and restores the full unhighlighted render (#66)", async () => {
    const user = userEvent.setup();
    renderGraphView();
    const svg = await screen.findByTestId("graph-svg");

    await user.click(screen.getByTestId("graph-far-cluster-button"));
    await screen.findByTestId("graph-far-cluster-panel");
    // 激活远簇选中对：两端高亮，其余节点降透明度（此时 selection 与聚焦中心皆空）
    await user.click(screen.getByTestId("graph-far-cluster-pair-c-kafka-c-flink"));
    await waitFor(() => {
      expect(
        svg
          .querySelector(`[data-testid="graph-node"][data-node-id="c-mq"]`)
          ?.getAttribute("data-dimmed"),
      ).toBe("true");
    });

    // 按 Escape 与点击画布空白同等重置：全量渲染恢复，无节点降透明度
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        svg
          .querySelector(`[data-testid="graph-node"][data-node-id="c-mq"]`)
          ?.getAttribute("data-dimmed"),
      ).toBe("false");
    });
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-kafka"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
    expect(
      svg
        .querySelector(`[data-testid="graph-node"][data-node-id="c-flink"]`)
        ?.getAttribute("data-dimmed"),
    ).toBe("false");
  });

  it("renders true empty state when no far-cluster hints exist", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.fetchFarClusterHints).mockResolvedValue({
      items: [],
      total: 0,
      threshold_hops: 4,
      scanned_at: "2026-12-09T00:00:00Z",
    });
    renderGraphView();
    await screen.findByTestId("graph-svg");

    await user.click(screen.getByTestId("graph-far-cluster-button"));
    expect(await screen.findByTestId("graph-far-cluster-empty")).not.toBeNull();
    expect(screen.getByText("暂无远簇提示")).not.toBeNull();
  });
});
