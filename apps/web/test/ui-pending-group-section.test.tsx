// @vitest-environment happy-dom
import { PendingGroupSection } from "@/features/glossary/PendingGroupSection";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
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
    batchConfirmConcepts: vi.fn(),
    batchRejectConcepts: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

function pendingCard(name: string, ready: boolean): ConceptCard {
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
    ready_to_confirm: ready,
    suggested_domain_ids: [],
  };
}

function subsection(label: string): HTMLElement {
  const nodes = screen.getAllByTestId("pending-group-subsection");
  const node = nodes.find((el) => el.getAttribute("data-readiness") === label);
  if (!node) {
    throw new Error(`未找到就绪分段：${label}`);
  }
  return node;
}

function renderSection(group: ConceptGroup, onOpenCard = vi.fn()) {
  const qc = createInteractiveQueryClient();
  const view = render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        <PendingGroupSection group={group} splitByReadiness onOpenCard={onOpenCard} />
      </AntApp>
    </QueryClientProvider>,
  );
  return {
    ...view,
    onOpenCard,
    rerenderGroup: (next: ConceptGroup) =>
      view.rerender(
        <QueryClientProvider client={qc}>
          <AntApp>
            <ToastApiBinding />
            <PendingGroupSection group={next} splitByReadiness onOpenCard={onOpenCard} />
          </AntApp>
        </QueryClientProvider>,
      ),
  };
}

const MIXED_GROUP: ConceptGroup = {
  key: "__pending_suggested__:dom-eng",
  label: "建议归入：工程笔记",
  count: 3,
  suggested_domain_id: "dom-eng",
  items: [
    pendingCard("布隆过滤器", true),
    pendingCard("滑动窗口", true),
    pendingCard("待补全词", false),
  ],
};

describe("v2.0 ADR-095 UI: 候选分组分节（组头全选 / 批量区 / 两级就绪分段）", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("splits the group into ready and needs-completion sub-sections with bare counts and keeps the group key", async () => {
    const { onOpenCard } = renderSection(MIXED_GROUP);

    const section = screen.getByTestId("pending-group-section");
    expect(section.getAttribute("data-group-key")).toBe("__pending_suggested__:dom-eng");
    // 组头：组名 + 裸数字总数 + 「全选本组」
    expect(section.textContent).toContain("建议归入：工程笔记");
    expect(
      within(section).getByTestId("pending-group-select-all").closest("label")?.textContent,
    ).toContain("全选本组");

    expect(within(subsection("可直接确认")).getAllByTestId("concept-row")).toHaveLength(2);
    expect(subsection("可直接确认").textContent).toContain("2");
    expect(
      within(subsection("需先补全")).getAllByTestId("pending-batch-checkbox-disabled"),
    ).toHaveLength(1);
    expect(subsection("需先补全").textContent).toContain("1");

    // 未选中时组头不出现批量操作区
    expect(within(section).queryByTestId("pending-group-actions")).toBeNull();

    // 点行进详情
    await userEvent
      .setup()
      .click(within(subsection("可直接确认")).getAllByTestId("concept-row")[0]!);
    expect(onOpenCard).toHaveBeenCalledWith(expect.objectContaining({ name: "布隆过滤器" }));
  });

  it("omits an empty sub-section and drops selections that are no longer ready after a refresh", async () => {
    const user = userEvent.setup();
    const { rerenderGroup } = renderSection(MIXED_GROUP);

    await user.click(screen.getByTestId("pending-group-select-all"));
    expect(screen.getByTestId("pending-group-actions").textContent).toContain("已选 2 项");

    // 刷新后「滑动窗口」已不可确认：选中项自动失效，计数跟随
    rerenderGroup({
      ...MIXED_GROUP,
      items: [
        pendingCard("布隆过滤器", true),
        pendingCard("滑动窗口", false),
        pendingCard("待补全词", false),
      ],
    });
    await waitFor(() => {
      expect(screen.getByTestId("pending-group-actions").textContent).toContain("已选 1 项");
    });
    expect(screen.getByTestId("btn-batch-confirm-concepts").textContent).toBe("批量确认 (1)");

    // 只剩「需先补全」时分段退化：空段不渲染
    rerenderGroup({
      key: "__pending_unassigned__",
      label: "未归域",
      count: 1,
      items: [pendingCard("待补全词", false)],
    });
    expect(screen.queryByTestId("pending-group-actions")).toBeNull();
    expect(screen.getAllByTestId("pending-group-subsection")).toHaveLength(1);
    expect(subsection("需先补全")).toBeTruthy();
  });
});
