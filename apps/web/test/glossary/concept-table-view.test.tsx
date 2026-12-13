// @vitest-environment happy-dom
import { ConceptTableView } from "@/features/glossary/ConceptTableView";
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ConceptTypeDef, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "../helpers/ui-test-utils";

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
    listConceptTypes: vi.fn(),
    listDomains: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
    listPendingRelations: vi.fn(async () => ({ items: [], total: 0 })),
  },
}));

const CONCEPT_TYPES: ConceptTypeDef[] = [
  {
    key: "algorithm",
    label: "算法",
    description: "计算步骤与复杂度分析",
    suggested_property_keys: ["时间复杂度", "空间复杂度"],
  },
  {
    key: "system",
    label: "系统组件",
    suggested_property_keys: ["通信协议"],
  },
];

const CARDS: ConceptCard[] = [
  {
    id: "c-kafka",
    domain_ids: ["d-mq"],
    name: "Apache Kafka",
    aliases: ["Kafka"],
    summary: "分布式消息队列",
    key_points_preview: [],
    tags: ["消息队列"],
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/Apache-Kafka.md",
    type: "system",
    updated_at: "2026-12-08T08:30:00Z",
    properties_count: 1,
    relations_count: 4,
    evidence_count: 3,
  },
  {
    id: "c-raft",
    domain_ids: ["d-dist"],
    name: "Raft",
    aliases: [],
    summary: "一致性共识算法",
    key_points_preview: [],
    tags: [],
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/Raft.md",
    type: "algorithm",
    updated_at: "2026-12-01T10:00:00Z",
    properties_count: 0,
    relations_count: 2,
    evidence_count: 1,
  },
  {
    id: "c-legacy",
    domain_ids: [],
    name: "旧概念",
    aliases: [],
    summary: "历史未分类概念",
    key_points_preview: [],
    tags: [],
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/legacy.md",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 0,
  },
];

const DOMAIN_MAP = new Map<string, string>([
  ["d-mq", "消息中间件"],
  ["d-dist", "分布式系统"],
]);

describe("M24 ConceptTableView", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: CONCEPT_TYPES,
      ontology_version: 2,
    });
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [
        {
          id: "d-mq",
          name: "消息中间件",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
        {
          id: "d-dist",
          name: "分布式系统",
          color: "teal",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
      ],
      ontology_version: 2,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders rows with type label / 未分类, bare counts, honest timestamps, and no 已确认 badge text", () => {
    const onOpenCertified = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptTableView
          items={CARDS}
          conceptTypes={CONCEPT_TYPES}
          domainNameById={DOMAIN_MAP}
          onOpenCertified={onOpenCertified}
        />
      </QueryClientProvider>,
    );

    const rows = screen.getAllByTestId("concept-table-row");
    expect(rows).toHaveLength(3);

    const kafkaRow = rows[0]!;
    expect(within(kafkaRow).getByText("Apache Kafka")).not.toBeNull();
    expect(within(kafkaRow).getByText("Kafka")).not.toBeNull();
    expect(within(kafkaRow).getByText("系统组件")).not.toBeNull();
    expect(within(kafkaRow).getByText("消息中间件")).not.toBeNull();
    expect(within(kafkaRow).getByText("4")).not.toBeNull();
    expect(within(kafkaRow).getByText("3")).not.toBeNull();
    // UI-CHECKLIST #16：表格行不重复显示「已确认」文字，仅以 8px 状态灯承载
    expect(within(kafkaRow).queryByText("已确认")).toBeNull();
    expect(within(kafkaRow).getByTestId("concept-table-status-dot").getAttribute("title")).toBe(
      "已确认",
    );

    const legacyRow = rows[2]!;
    expect(within(legacyRow).getByText("未分类")).not.toBeNull();
    // 缺 updated_at 与知识域时诚实显示 "—"，不伪造时间
    expect(within(legacyRow).getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("filters by concept type and triggers onOpenCertified when clicking a row", async () => {
    const user = userEvent.setup();
    const onOpenCertified = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptTableView
          items={CARDS}
          conceptTypes={CONCEPT_TYPES}
          domainNameById={DOMAIN_MAP}
          onOpenCertified={onOpenCertified}
        />
      </QueryClientProvider>,
    );

    const selectRoot = screen.getByTestId("concept-table-type-filter");
    await user.click(selectRoot.querySelector(".ant-select-selector") ?? selectRoot);
    await user.click(await screen.findByTitle("算法"));

    await waitFor(() => {
      expect(screen.getAllByTestId("concept-table-row")).toHaveLength(1);
    });
    expect(screen.getByText("Raft")).not.toBeNull();
    expect(screen.queryByText("Apache Kafka")).toBeNull();

    await user.click(screen.getByTestId("concept-table-row"));
    expect(onOpenCertified).toHaveBeenCalledWith("c-raft");
  });

  it("renders honest loading, error with retry, and true empty states", async () => {
    const onRetry = vi.fn();
    const qc = createInteractiveQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ConceptTableView
          items={[]}
          conceptTypes={CONCEPT_TYPES}
          isLoading
          onOpenCertified={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("concept-table-loading")).not.toBeNull();
    expect(screen.queryByTestId("concept-table-empty")).toBeNull();

    rerender(
      <QueryClientProvider client={qc}>
        <ConceptTableView
          items={[]}
          conceptTypes={CONCEPT_TYPES}
          isError
          error={new Error("网络异常")}
          onRetry={onRetry}
          onOpenCertified={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("concept-table-error")).not.toBeNull();
    expect(screen.queryByTestId("concept-table-empty")).toBeNull();

    rerender(
      <QueryClientProvider client={qc}>
        <ConceptTableView items={[]} conceptTypes={CONCEPT_TYPES} onOpenCertified={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("concept-table-empty")).not.toBeNull();
    expect(screen.getByText("没有符合当前筛选条件的概念")).not.toBeNull();
  });

  it("keeps the three front-end local sorters 关系数 / 证据数 / 更新时间 (v3.5 M32 验 4)", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptTableView
          items={CARDS}
          conceptTypes={CONCEPT_TYPES}
          domainNameById={DOMAIN_MAP}
          onOpenCertified={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const rowIds = () =>
      screen.getAllByTestId("concept-table-row").map((row) => row.getAttribute("data-concept-id"));
    // 服务端顺序（按名称）原样呈现：表格既有排序是前端本地列排序，不做列表级排序
    expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]);
    const sortableHeaders = screen
      .getAllByRole("columnheader")
      .filter((th) => th.querySelector(".ant-table-column-sorter"));
    expect(sortableHeaders.map((th) => th.textContent?.trim())).toEqual([
      "关系数",
      "证据数",
      "更新时间",
    ]);

    // 关系数 0 / 2 / 4：一击升序，二击降序，三击取消恢复原序
    const relationsHeader = screen.getByRole("columnheader", { name: "关系数" });
    await user.click(relationsHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-legacy", "c-raft", "c-kafka"]));
    await user.click(relationsHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));
    await user.click(relationsHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));
    expect(relationsHeader.getAttribute("aria-sort")).toBeNull();

    // 证据数 0 / 1 / 3
    await user.click(screen.getByRole("columnheader", { name: "证据数" }));
    await waitFor(() => expect(rowIds()).toEqual(["c-legacy", "c-raft", "c-kafka"]));
    await user.click(screen.getByRole("columnheader", { name: "证据数" }));
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));
    await user.click(screen.getByRole("columnheader", { name: "证据数" }));
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));

    // 更新时间：缺失值垫底（旧概念无 updated_at），2026-12-01 < 2026-12-08 < 缺失
    const updatedHeader = screen.getByRole("columnheader", { name: "更新时间" });
    await user.click(updatedHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-legacy", "c-raft", "c-kafka"]));
    expect(updatedHeader.getAttribute("aria-sort")).toBe("ascending");
    await user.click(updatedHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));
    expect(updatedHeader.getAttribute("aria-sort")).toBe("descending");
    await user.click(updatedHeader);
    await waitFor(() => expect(rowIds()).toEqual(["c-kafka", "c-raft", "c-legacy"]));
    expect(updatedHeader.getAttribute("aria-sort")).toBeNull();
  });

  it("switches ConceptsOverview between 组卡 and 表格 via Segmented control", async () => {
    const listResponse: ListConceptsResponse = {
      items: CARDS,
      groups: [
        {
          key: "d-mq",
          label: "消息中间件",
          count: 3,
          items: CARDS,
          jump: { kind: "domain", domain_id: "d-mq" },
        },
      ],
      counts: { all: 3, pending: 0, certified: 3, invalid: 0 },
      tags: ["消息队列"],
    };
    vi.mocked(apiClient.listConcepts).mockResolvedValue(listResponse);

    const user = userEvent.setup();
    const onOpenCertified = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptsOverview
          onOpenCertified={onOpenCertified}
          onOpenPending={vi.fn()}
          onOpenCreateConcept={vi.fn()}
          onJumpTarget={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByTestId("concept-group-grid");
    const viewSwitch = screen.getByTestId("concept-view-switch");
    await user.click(within(viewSwitch).getByText("表格"));

    expect(await screen.findByTestId("concept-table-view")).not.toBeNull();
    expect(screen.getAllByTestId("concept-table-row")).toHaveLength(3);
  });
});
