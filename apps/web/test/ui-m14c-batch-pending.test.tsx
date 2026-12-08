// @vitest-environment happy-dom
import { PendingGroupList } from "@/features/glossary/PendingGroupList";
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

function pendingCard(name: string, overrides: Partial<ConceptCard> = {}): ConceptCard {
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
    ready_to_confirm: true,
    suggested_domain_ids: [],
    ...overrides,
  };
}

const ENG_DOMAIN_ID = "dom-eng";
const PENDING_GROUPS: ConceptGroup[] = [
  {
    key: "__pending_suggested__:dom-eng",
    label: "建议归入：工程笔记",
    count: 3,
    suggested_domain_id: ENG_DOMAIN_ID,
    items: [
      pendingCard("布隆过滤器", { suggested_domain_ids: [ENG_DOMAIN_ID] }),
      pendingCard("滑动窗口", { suggested_domain_ids: [ENG_DOMAIN_ID] }),
      pendingCard("待补全词", {
        ready_to_confirm: false,
        suggested_domain_ids: [ENG_DOMAIN_ID],
      }),
    ],
  },
  {
    key: "__pending_unassigned__",
    label: "未归域",
    count: 1,
    items: [pendingCard("零拷贝")],
  },
];

function sectionOf(label: string): HTMLElement {
  const section = screen
    .getAllByTestId("pending-group-section")
    .find((node) => node.textContent?.includes(label));
  if (!section) {
    throw new Error(`未找到分组：${label}`);
  }
  return section;
}

describe("v1.4 M14c + v2.0 ADR-095 UI: 待确认候选分组全选、批量确认与批量忽略（选择按组隔离）", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("disables checkbox for incomplete drafts, selects only ready items of the group, and dispatches batch confirm & reject", async () => {
    vi.mocked(apiClient.batchConfirmConcepts).mockResolvedValue({
      confirmed: [
        { pending_key: "布隆过滤器", concept_id: "c-1", name: "布隆过滤器" },
        { pending_key: "滑动窗口", concept_id: "c-2", name: "滑动窗口" },
      ],
      skipped: [],
      ontology_version: 3,
    });
    vi.mocked(apiClient.batchRejectConcepts).mockResolvedValue({
      rejected_keys: ["布隆过滤器"],
      skipped: [],
    });

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingGroupList
            groups={PENDING_GROUPS}
            excludedPendingKeys={new Set()}
            onOpenCard={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const engSection = sectionOf("建议归入：工程笔记");
    expect(within(engSection).getAllByTestId("pending-batch-checkbox")).toHaveLength(2);
    const disabledBoxes = within(engSection).getAllByTestId("pending-batch-checkbox-disabled");
    expect(disabledBoxes).toHaveLength(1);
    expect((disabledBoxes[0] as HTMLInputElement).disabled).toBe(true);

    // 点「全选本组」仅选中本组 2 个可确认项，不含待补全词
    await user.click(within(engSection).getByTestId("pending-group-select-all"));
    const batchConfirmBtn = within(engSection).getByTestId("btn-batch-confirm-concepts");
    expect(batchConfirmBtn.textContent).toContain("批量确认 (2)");
    expect(within(engSection).getByTestId("batch-confirm-excerpt-notice").textContent).toBe(
      "出处摘录将对团队可见",
    );

    await user.click(batchConfirmBtn);
    await waitFor(() => {
      expect(apiClient.batchConfirmConcepts).toHaveBeenCalledWith({
        pending_keys: ["布隆过滤器", "滑动窗口"],
      });
    });
  });

  it("keeps selection inside its own group: another group shows no actions and its own Select All picks only its rows", async () => {
    vi.mocked(apiClient.batchRejectConcepts).mockResolvedValue({
      rejected_keys: ["零拷贝"],
      skipped: [],
    });

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingGroupList
            groups={PENDING_GROUPS}
            excludedPendingKeys={new Set()}
            onOpenCard={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const engSection = sectionOf("建议归入：工程笔记");
    const unassignedSection = sectionOf("未归域");

    await user.click(within(engSection).getByTestId("pending-group-select-all") as HTMLElement);
    expect(within(engSection).getByTestId("btn-batch-confirm-concepts").textContent).toContain(
      "批量确认 (2)",
    );
    // 另一组没有任何选中，组头不出现批量操作区
    expect(within(unassignedSection).queryByTestId("pending-group-actions")).toBeNull();
    expect(within(unassignedSection).queryByTestId("btn-batch-confirm-concepts")).toBeNull();

    // 在另一组全选：只选本组行，且不影响前一组已选计数
    await user.click(
      within(unassignedSection).getByTestId("pending-group-select-all") as HTMLElement,
    );
    expect(within(unassignedSection).getByTestId("btn-batch-confirm-concepts").textContent).toBe(
      "批量确认 (1)",
    );
    expect(within(engSection).getByTestId("btn-batch-confirm-concepts").textContent).toContain(
      "批量确认 (2)",
    );

    // 「取消」只清空本组
    await user.click(within(engSection).getByTestId("btn-batch-clear-selection"));
    expect(within(engSection).queryByTestId("pending-group-actions")).toBeNull();
    expect(within(unassignedSection).getByTestId("btn-batch-confirm-concepts").textContent).toBe(
      "批量确认 (1)",
    );

    // 未归域组批量忽略只带本组的键
    await user.click(within(unassignedSection).getByTestId("btn-batch-reject-concepts"));
    const popOk = await screen.findByRole("button", { name: "永久忽略" });
    await user.click(popOk);
    await waitFor(() => {
      expect(apiClient.batchRejectConcepts).toHaveBeenCalledWith({ pending_keys: ["零拷贝"] });
    });
  });

  it("shows a disabled Select All and a completion hint when a group has no ready drafts", () => {
    const qc = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <PendingGroupList
            groups={[
              {
                key: "__pending_unassigned__",
                label: "未归域",
                count: 1,
                items: [pendingCard("待补全词", { ready_to_confirm: false })],
              },
            ]}
            excludedPendingKeys={new Set()}
            onOpenCard={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    const section = sectionOf("未归域");
    expect(
      (within(section).getByTestId("pending-group-select-all") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(section.textContent).toContain("暂无可直接确认的条目");
    expect(within(section).queryByTestId("pending-group-actions")).toBeNull();
  });
});
