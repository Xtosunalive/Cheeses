// @vitest-environment happy-dom
import { ConceptTableView } from "@/features/glossary/ConceptTableView";
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import { readConceptViewMemory, resetConceptViewMemory } from "@/features/glossary/view-memory";
import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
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
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
    listPendingRelations: vi.fn(async () => ({ items: [], total: 0 })),
  },
}));

function makeCard(base: { id: string; name: string } & Partial<ConceptCard>): ConceptCard {
  const { id, name, ...overrides } = base;
  return {
    id,
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points_preview: ["要点甲", "要点乙"],
    tags: [],
    certification: "certified",
    format_status: "valid",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 1,
    note_path: `concepts/${id}.md`,
    ...overrides,
  };
}

const CARD_ALGO_1 = makeCard({ id: "c-a", name: "概念甲", type: "algorithm", relations_count: 2 });
const CARD_ALGO_2 = makeCard({ id: "c-b", name: "概念乙", type: "algorithm" });
const CARD_UNFILED = makeCard({ id: "c-c", name: "概念丙" });
// 模拟服务端卡片投影扩展前的前向兼容：卡片携带 lifecycle 投影时本地归组细分到「已退役」
const CARD_RETIRED = {
  ...makeCard({ id: "c-r", name: "概念丁" }),
  lifecycle: "retired",
} as ConceptCard;

// v3.2 #72：待确认候选在生命周期维度独立成「待确认」组，不混入「启用中」
const PENDING_CARD = makeCard({
  id: "p-1",
  name: "候选戊",
  certification: "pending",
  pending_key: "pk-1",
});

const ALL_LIST: ListConceptsResponse = {
  items: [CARD_ALGO_1, CARD_ALGO_2, CARD_UNFILED, CARD_RETIRED],
  groups: [
    {
      key: "d-default",
      label: "默认知识域",
      count: 4,
      items: [CARD_ALGO_1, CARD_ALGO_2, CARD_UNFILED, CARD_RETIRED],
    },
  ],
  counts: { all: 4, pending: 0, certified: 4, invalid: 0 },
  tags: [],
};

// 终验裁决 #64 硬伤 2：组级汇总不再消费服务端 concept-group-summaries（其仅按 domain
// 过滤、不含 pending，与筛选后成员失配）——组头三计数一律由当前加载卡片同源求和。
// 上述夹具卡片求和：algorithm 组 = 概念 2 / 关系 2 / 证据 2；active 组 = 概念 3 / 关系 2 / 证据 3。

const CONCEPT_TYPES = [{ key: "algorithm", label: "算法", suggested_property_keys: [] }];

function renderOverview(props?: Partial<ComponentProps<typeof ConceptsOverview>>) {
  const node: ReactNode = (
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <ConceptsOverview
        onOpenCertified={vi.fn()}
        onOpenPending={vi.fn()}
        onOpenCreateConcept={() => undefined}
        onJumpTarget={vi.fn()}
        {...props}
      />
    </QueryClientProvider>
  );
  render(node);
}

describe("M25 ConceptsOverview local group dimensions (type / lifecycle)", () => {
  beforeEach(() => {
    setupDomShims();
    resetConceptViewMemory();
    // v3.5 M32：分组视角偏好迁至浏览器本地存储，逐例清空避免串味
    window.localStorage.clear();
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue(ALL_LIST);
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: CONCEPT_TYPES,
      ontology_version: 1,
    });
    window.location.hash = "#/concepts";
  });

  afterEach(() => {
    cleanup();
    resetConceptViewMemory();
    window.localStorage.clear();
  });

  it("groups locally by concept type with member-derived summary counts and no server group_by param", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按概念类型" }));

    // 本地维度不传 server group_by（shared 契约冻结），也不再调用服务端分组汇总
    await waitFor(() => {
      expect(vi.mocked(apiClient.listConcepts).mock.lastCall?.[0]?.group_by).toBeUndefined();
    });

    // 组头概念数与关系/证据汇总与成员同源本地聚合（裸数字）：
    // algorithm 组 = CARD_ALGO_1(2 关系 1 证据) + CARD_ALGO_2(0 关系 1 证据)
    const algoGroup = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "algorithm",
    )!;
    expect(within(algoGroup).getByTestId("concept-group-count").textContent).toBe("2");
    const algoSummary = screen.getByTestId("concept-group-summary-algorithm");
    expect(algoSummary.textContent).toContain("关系 2");
    expect(algoSummary.textContent).toContain("证据 2");

    // 未分类兜底组殿后，以已注册类型显示名为组名
    const labels = screen
      .getAllByTestId("concept-group-card")
      .map((node) => node.getAttribute("data-group-key"));
    expect(labels[labels.length - 1]).toBe("uncategorized");
  });

  it("groups locally by lifecycle into 启用中/已退役 with member-derived counts", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按生命周期" }));

    const groups = screen
      .getAllByTestId("concept-group-card")
      .map((node) => node.getAttribute("data-group-key"));
    // 启用中恒先于已退役；携带 lifecycle 投影的卡片细分到已退役组
    expect(groups).toEqual(["active", "retired"]);
    const retiredGroup = screen
      .getAllByTestId("concept-group-card")
      .find((node) => node.getAttribute("data-group-key") === "retired")!;
    expect(within(retiredGroup).getByTestId("concept-group-count").textContent).toBe("1");
    const retiredSummary = screen.getByTestId("concept-group-summary-retired");
    expect(retiredSummary.textContent).toContain("关系 0");
    expect(retiredSummary.textContent).toContain("证据 1");
    // 零底层黑话：不出现 lifecycle / pending / certified 等内部术语
    expect(screen.queryByText(/lifecycle/)).toBeNull();
    expect(screen.queryByText(/certified/)).toBeNull();
  });

  it("separates pending candidates into a dedicated 待确认 group under the lifecycle dimension (#72)", async () => {
    // 「全部」页签：已确认 + 待确认候选混排
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      ...ALL_LIST,
      items: [CARD_ALGO_1, CARD_ALGO_2, PENDING_CARD, CARD_RETIRED],
      counts: { all: 4, pending: 1, certified: 3, invalid: 0 },
    });
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按生命周期" }));

    // 组序：待确认殿前 → 启用中 → 已退役；pending 候选不再无标注混入「启用中」
    const groups = screen
      .getAllByTestId("concept-group-card")
      .map((node) => node.getAttribute("data-group-key"));
    expect(groups).toEqual(["pending", "active", "retired"]);

    // 待确认组组头计数与成员严格同源：成员 1，关系 0 / 证据 1（夹具卡片求和）
    const pendingGroup = screen
      .getAllByTestId("concept-group-card")
      .find((node) => node.getAttribute("data-group-key") === "pending")!;
    expect(within(pendingGroup).getByTestId("concept-group-count").textContent).toBe("1");
    const pendingSummary = screen.getByTestId("concept-group-summary-pending");
    expect(pendingSummary.textContent).toContain("关系 0");
    expect(pendingSummary.textContent).toContain("证据 1");

    // 启用中组仅剩已确认成员，计数与成员同源（CARD_ALGO_1 + CARD_ALGO_2）
    const activeGroup = screen
      .getAllByTestId("concept-group-card")
      .find((node) => node.getAttribute("data-group-key") === "active")!;
    expect(within(activeGroup).getByTestId("concept-group-count").textContent).toBe("2");

    // 零底层黑话：组名用「待确认」，不出现 pending 内部术语
    expect(pendingGroup.textContent).toContain("待确认");
    expect(screen.queryByText(/pending/)).toBeNull();
  });

  it("persists the manually chosen local dimension in the browser preference", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按生命周期" }));
    await waitFor(() => {
      expect(window.localStorage.getItem("cheeses.glossary.groupBy")).toBe("lifecycle");
    });
  });

  it("renders table view with per-group summary rows for the local dimensions", async () => {
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptTableView
          items={[CARD_ALGO_1, CARD_ALGO_2, CARD_UNFILED]}
          conceptTypes={CONCEPT_TYPES}
          groupDimension="type"
          onOpenCertified={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const algoSection = await screen.findByTestId("concept-table-group-algorithm");
    // 组头标签「算法」（组内类型列同名格并存，故用 getAllByText）
    expect(within(algoSection).getAllByText("算法").length).toBeGreaterThan(0);
    // 组级汇总行：概念数 / 关系数 / 证据数由本节成员卡片同源聚合（裸数字）
    const summaryText = algoSection.textContent;
    expect(summaryText).toContain("概念 2");
    expect(summaryText).toContain("关系 2");
    expect(summaryText).toContain("证据 2");
    expect(within(algoSection).getAllByTestId("concept-table-row")).toHaveLength(2);

    const unfiledSection = screen.getByTestId("concept-table-group-uncategorized");
    expect(within(unfiledSection).getAllByTestId("concept-table-row")).toHaveLength(1);
  });
});
