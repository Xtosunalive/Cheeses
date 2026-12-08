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
    fetchConceptGroupSummaries: vi.fn(),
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

const TYPE_SUMMARIES = {
  by_type: [
    {
      group_key: "algorithm",
      label: "算法",
      concept_count: 2,
      relation_count_total: 5,
      evidence_count_total: 9,
    },
    {
      group_key: "uncategorized",
      label: "未分类",
      concept_count: 2,
      relation_count_total: 1,
      evidence_count_total: 2,
    },
  ],
  by_lifecycle: [
    {
      group_key: "active",
      label: "启用中",
      concept_count: 3,
      relation_count_total: 6,
      evidence_count_total: 10,
    },
    {
      group_key: "retired",
      label: "已退役",
      concept_count: 1,
      relation_count_total: 0,
      evidence_count_total: 1,
    },
  ],
  scanned_at: "2026-12-09T00:00:00Z",
};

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
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue(ALL_LIST);
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: CONCEPT_TYPES,
      ontology_version: 1,
    });
    vi.mocked(apiClient.fetchConceptGroupSummaries).mockResolvedValue(TYPE_SUMMARIES);
    window.location.hash = "#/concepts";
  });

  afterEach(() => {
    cleanup();
    resetConceptViewMemory();
  });

  it("groups locally by concept type with server-truth summary counts and no server group_by param", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按概念类型" }));

    // 本地维度不传 server group_by（shared 契约冻结）
    await waitFor(() => {
      expect(vi.mocked(apiClient.fetchConceptGroupSummaries)).toHaveBeenCalled();
      expect(vi.mocked(apiClient.listConcepts).mock.lastCall?.[0]?.group_by).toBeUndefined();
    });

    // 组头概念数用服务端真值渲染（裸数字），关系数/证据数走组级汇总行
    const algoGroup = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "algorithm",
    )!;
    expect(within(algoGroup).getByTestId("concept-group-count").textContent).toBe("2");
    const algoSummary = screen.getByTestId("concept-group-summary-algorithm");
    expect(algoSummary.textContent).toContain("关系 5");
    expect(algoSummary.textContent).toContain("证据 9");

    // 未分类兜底组殿后，以已注册类型显示名为组名
    const labels = screen
      .getAllByTestId("concept-group-card")
      .map((node) => node.getAttribute("data-group-key"));
    expect(labels[labels.length - 1]).toBe("uncategorized");
  });

  it("groups locally by lifecycle into 启用中/已退役 with server-truth counts", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按生命周期" }));

    await waitFor(() => {
      expect(vi.mocked(apiClient.fetchConceptGroupSummaries)).toHaveBeenCalled();
    });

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

  it("keeps the view memory compatible with the new local dimensions", async () => {
    const user = userEvent.setup();
    renderOverview();

    await screen.findByTestId("concept-group-card");
    await user.click(screen.getByTestId("concept-group-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "按生命周期" }));
    await waitFor(() => {
      expect(readConceptViewMemory().groupBy).toBe("lifecycle");
    });
  });

  it("renders table view with per-group summary rows for the local dimensions", async () => {
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ConceptTableView
          items={[CARD_ALGO_1, CARD_ALGO_2, CARD_UNFILED]}
          conceptTypes={CONCEPT_TYPES}
          groupDimension="type"
          groupSummaries={TYPE_SUMMARIES}
          onOpenCertified={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const algoSection = await screen.findByTestId("concept-table-group-algorithm");
    // 组头标签「算法」（组内类型列同名格并存，故用 getAllByText）
    expect(within(algoSection).getAllByText("算法").length).toBeGreaterThan(0);
    // 组级汇总行：概念数 / 关系数 / 证据数服务端真值（裸数字）
    const summaryText = algoSection.textContent;
    expect(summaryText).toContain("概念 2");
    expect(summaryText).toContain("关系 5");
    expect(summaryText).toContain("证据 9");
    expect(within(algoSection).getAllByTestId("concept-table-row")).toHaveLength(2);

    const unfiledSection = screen.getByTestId("concept-table-group-uncategorized");
    expect(within(unfiledSection).getAllByTestId("concept-table-row")).toHaveLength(1);
  });
});
