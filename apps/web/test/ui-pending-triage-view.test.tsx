// @vitest-environment happy-dom
import { PendingTriageView } from "@/features/glossary/PendingTriageView";
import { ApiClientError, apiClient } from "@/lib/api-client";
import type { ConceptCard, ConceptGroup, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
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
    listPendingRelations: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

function pendingCard(name: string, ready = true): ConceptCard {
  return {
    id: name,
    pending_key: name,
    name,
    aliases: [],
    summary: "",
    key_points_preview: [],
    tags: [],
    certification: "pending",
    format_status: "valid",
    note_path: "",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 1,
    first_evidence_excerpt: `${name} 的摘录。`,
    ready_to_confirm: ready,
    suggested_domain_ids: [],
  };
}

const GROUPS: ConceptGroup[] = [
  {
    key: "__pending_suggested__:dom-eng",
    label: "建议归入：工程笔记",
    count: 1,
    suggested_domain_id: "dom-eng",
    items: [pendingCard("布隆过滤器")],
  },
  { key: "__pending_unassigned__", label: "未归域", count: 1, items: [pendingCard("滑动窗口")] },
];

function listResponse(overrides: Partial<ListConceptsResponse> = {}): ListConceptsResponse {
  return {
    items: [...GROUPS[0]!.items, ...GROUPS[1]!.items],
    groups: GROUPS,
    counts: { all: 2, pending: 2, certified: 0, invalid: 0 },
    tags: [],
    ...overrides,
  };
}

function renderView(props: Partial<React.ComponentProps<typeof PendingTriageView>> = {}) {
  const qc = createInteractiveQueryClient();
  const onOpenPending = vi.fn();
  const onSearchChange = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <PendingTriageView
          onOpenPending={onOpenPending}
          onOpenConcept={vi.fn()}
          onSearchChange={onSearchChange}
          {...props}
        />
      </AntApp>
    </QueryClientProvider>,
  );
  return { onOpenPending, onSearchChange };
}

describe("v2.0 ADR-095 UI:「待我处理」候选专属视图", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.listPendingRelations).mockResolvedValue({ items: [], total: 0 });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders only a search box (in-page title retired per ADR-098), then candidate groups with two-level readiness", async () => {
    vi.mocked(apiClient.listConcepts).mockResolvedValue(listResponse());
    const user = userEvent.setup();
    const { onOpenPending } = renderView();

    const view = await screen.findByTestId("pending-triage-view");
    // ADR-098：页内「待我处理」大标题与随行总数退役（pending-triage-title 锚点退役），名称由左树/页签唯一承载
    expect(within(view).queryByTestId("pending-triage-title")).toBeNull();
    expect(within(view).queryByText("待我处理")).toBeNull();
    expect(apiClient.listConcepts).toHaveBeenCalledWith({ status: "pending" });

    // 不带状态页签 / 分组视角 / 标签筛选 / 新建入口，只保留搜索框
    expect(within(view).getByTestId("concept-search-input")).toBeTruthy();
    expect(within(view).queryByTestId("concept-group-switcher")).toBeNull();
    expect(within(view).queryByTestId("concept-tag-filter")).toBeNull();
    expect(within(view).queryByTestId("btn-create-concept")).toBeNull();
    for (const tab of ["all", "pending", "certified", "invalid"]) {
      expect(within(view).queryByTestId(`concept-tab-${tab}`)).toBeNull();
    }

    const sections = await screen.findAllByTestId("pending-group-section");
    expect(sections.map((node) => node.getAttribute("data-group-key"))).toEqual([
      "__pending_suggested__:dom-eng",
      "__pending_unassigned__",
    ]);
    // 专属视图下每个分节再分「可直接确认 / 需先补全」
    expect(within(sections[0]!).getByText("可直接确认")).toBeTruthy();
    expect(within(sections[0]!).queryByText("需先补全")).toBeNull();
    expect(within(sections[0]!).getByTestId("pending-group-select-all")).toBeTruthy();

    await user.click(within(sections[1]!).getByTestId("concept-row"));
    expect(onOpenPending).toHaveBeenCalledWith("滑动窗口");
  });

  it("excludes candidates already covered by a synonym cluster from the group rows", async () => {
    const cluster: NonNullable<ListConceptsResponse["clusters"]>[number] = {
      cluster_id: "sc-1",
      run_id: "run-1",
      target_mode: "merge_pending",
      primary_key: "布隆过滤器",
      member_pending_keys: ["布隆过滤器"],
      rationale: "同名候选。",
      created_at: "2026-12-07T00:00:00.000Z",
    };
    vi.mocked(apiClient.listConcepts).mockResolvedValue(listResponse({ clusters: [cluster] }));
    renderView();
    const rows = await screen.findAllByTestId("concept-row");
    expect(rows.map((row) => row.getAttribute("data-concept-name"))).toEqual(["滑动窗口"]);
  });

  it("passes the search text to the query and reports it to the host", async () => {
    vi.mocked(apiClient.listConcepts).mockResolvedValue(listResponse());
    const user = userEvent.setup();
    const { onSearchChange } = renderView({ initialQuery: "" });

    await screen.findAllByTestId("pending-group-section");
    await user.type(screen.getByTestId("concept-search-input"), "滑动");
    await waitFor(() => {
      expect(apiClient.listConcepts).toHaveBeenLastCalledWith({ status: "pending", q: "滑动" });
    });
    expect(onSearchChange).toHaveBeenLastCalledWith("滑动");
  });

  it("shows the empty state without groups and an honest retry state on request failure", async () => {
    vi.mocked(apiClient.listConcepts).mockResolvedValueOnce(
      listResponse({ items: [], groups: [] }),
    );
    const first = renderView();
    expect(await screen.findByText("没有待你处理的候选")).toBeTruthy();
    expect(screen.queryByTestId("pending-group-list")).toBeNull();
    cleanup();

    vi.mocked(apiClient.listConcepts).mockRejectedValueOnce(
      new ApiClientError(500, "INTERNAL_ERROR", "概念列表加载失败"),
    );
    const user = userEvent.setup();
    renderView({ initialQuery: "不存在的词" });
    expect(await screen.findByText("概念列表加载失败")).toBeTruthy();
    expect(screen.queryByText("没有符合搜索条件的待确认概念")).toBeNull();

    vi.mocked(apiClient.listConcepts).mockResolvedValueOnce(
      listResponse({ items: [], groups: [] }),
    );
    await user.click(screen.getByTestId("query-error-state-retry"));
    expect(await screen.findByText("没有符合搜索条件的待确认概念")).toBeTruthy();
    expect(first.onSearchChange).not.toHaveBeenCalled();
  });
});
