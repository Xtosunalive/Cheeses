// @vitest-environment happy-dom
import { ConceptCompactList } from "@/features/glossary/ConceptCompactList";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptGroup } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  },
}));

const PENDING_GROUPS: ConceptGroup[] = [
  {
    key: "__pending__",
    label: "待确认候选（未归域）",
    count: 3,
    items: [
      {
        id: "布隆过滤器",
        pending_key: "布隆过滤器",
        name: "布隆过滤器",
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
        first_evidence_excerpt: "前置拦截缓存穿透。",
        ready_to_confirm: true,
      },
      {
        id: "滑动窗口",
        pending_key: "滑动窗口",
        name: "滑动窗口",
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
        first_evidence_excerpt: "细粒度限流。",
        ready_to_confirm: true,
      },
      {
        id: "待补全词",
        pending_key: "待补全词",
        name: "待补全词",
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
        first_evidence_excerpt: "手动暂存尚缺要点。",
        ready_to_confirm: false,
      },
    ],
  },
];

describe("v1.4 M14c UI: 待确认列表多选批量确认与批量忽略", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("disables checkbox for incomplete drafts, selects only ready items via Select All, and dispatches batch confirm & reject", async () => {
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
          <ConceptCompactList
            groups={PENDING_GROUPS}
            groupBy="domain"
            excludedPendingKeys={new Set()}
            enablePendingBatchActions
            onOpenCard={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const enabledBoxes = screen.getAllByTestId("pending-batch-checkbox");
    const disabledBoxes = screen.getAllByTestId("pending-batch-checkbox-disabled");
    expect(enabledBoxes).toHaveLength(2);
    expect(disabledBoxes).toHaveLength(1);
    expect((disabledBoxes[0] as HTMLInputElement).disabled).toBe(true);

    // 点全选仅选中 2 个可确认项，不含待补全词
    await user.click(screen.getByTestId("pending-batch-select-all"));
    const batchConfirmBtn = screen.getByTestId("btn-batch-confirm-concepts");
    expect(batchConfirmBtn.textContent).toContain("批量确认 (2)");

    await user.click(batchConfirmBtn);
    await waitFor(() => {
      expect(apiClient.batchConfirmConcepts).toHaveBeenCalledWith({
        pending_keys: ["布隆过滤器", "滑动窗口"],
      });
    });

    // 单选一项后触发批量忽略 + Popconfirm
    await user.click(enabledBoxes[0]!);
    await user.click(screen.getByTestId("btn-batch-reject-concepts"));
    const popOk = await screen.findByRole("button", { name: "永久忽略" });
    await user.click(popOk);
    await waitFor(() => {
      expect(apiClient.batchRejectConcepts).toHaveBeenCalledWith({
        pending_keys: ["布隆过滤器"],
      });
    });
  });
});
