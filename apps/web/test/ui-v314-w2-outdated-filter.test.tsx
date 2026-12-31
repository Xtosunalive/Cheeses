// @vitest-environment happy-dom
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ListConceptsResponse } from "@cheeses/shared";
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
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    listDomains: vi.fn(async () => ({ items: [] })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
    listPendingRelations: vi.fn(async () => ({ items: [], total: 0 })),
  },
}));

function card(id: string, name: string, freshness?: ConceptCard["freshness"]): ConceptCard {
  return {
    id,
    domain_ids: ["d-1"],
    name,
    aliases: [],
    summary: `${name}简介`,
    key_points_preview: [],
    tags: [],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${id}.md`,
    properties_count: 0,
    relations_count: 0,
    evidence_count: 1,
    ...(freshness ? { freshness } : {}),
  };
}

function listResponse(items: ConceptCard[]): ListConceptsResponse {
  return {
    items,
    groups: [{ key: "d-1", label: "默认域", count: items.length, items }],
    counts: { all: items.length, pending: 0, certified: items.length, invalid: 0 },
    tags: [],
  };
}

describe("v3.14 W2 (#274) 仅看待更新 after inbox bulk sync (UI-R5-06)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps real changed / duplicate / deleted concepts visible after acknowledgement invalidates the list", async () => {
    const fresh = card("c-fresh", "仅平移原句", "fresh");
    const changed = card("c-changed", "改写句概念", "source_changed");
    const duplicate = card("c-dup", "重复句概念", "source_changed");
    const deleted = card("c-deleted", "已删源概念", "source_deleted");

    // 全部同步只刷新文档基线：重新拉取后概念列表仍带真实警示（不批量确认、不清警告）
    const afterSync = listResponse([fresh, changed, duplicate, deleted]);
    vi.mocked(apiClient.listConcepts).mockResolvedValue(afterSync);

    const user = userEvent.setup();
    const queryClient = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ConceptsOverview
          onOpenCertified={vi.fn()}
          onOpenPending={vi.fn()}
          onOpenCreateConcept={vi.fn()}
          onJumpTarget={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await screen.findByTestId("concept-outdated-only-switch");
    await screen.findByTestId("concept-group-grid");
    // 切到表格视角，行级 data-testid 便于断言筛选结果
    await user.click(within(screen.getByTestId("concept-view-switch")).getByText("表格"));
    await waitFor(() => expect(screen.getAllByTestId("concept-table-row")).toHaveLength(4));

    await user.click(screen.getByTestId("concept-outdated-only-switch"));
    const visibleNames = () =>
      screen
        .getAllByTestId("concept-table-row")
        .map((node) => node.getAttribute("data-concept-id"));
    await waitFor(() => expect(visibleNames()).toEqual(["c-changed", "c-dup", "c-deleted"]));
    expect(screen.getByTestId("concept-outdated-count").textContent).toBe("3");

    // 模拟全部同步结束后的失效重拉：仍能筛出真实变化，平移原句不出现
    vi.mocked(apiClient.listConcepts).mockClear();
    vi.mocked(apiClient.listConcepts).mockResolvedValue(afterSync);
    await queryClient.invalidateQueries({ queryKey: ["concepts"] });
    await waitFor(() => expect(apiClient.listConcepts).toHaveBeenCalled());
    await waitFor(() => expect(visibleNames()).toEqual(["c-changed", "c-dup", "c-deleted"]));
    expect(visibleNames()).not.toContain("c-fresh");
    expect(within(screen.getByTestId("concepts-overview")).queryByText(/批量/)).toBeNull();
  });
});
