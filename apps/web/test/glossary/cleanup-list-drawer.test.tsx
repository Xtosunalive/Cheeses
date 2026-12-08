// @vitest-environment happy-dom
import { CleanupListDrawer } from "@/features/glossary/CleanupListDrawer";
import { apiClient } from "@/lib/api-client";
import type { CleanupListResponse } from "@cheeses/shared";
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
    fetchCleanupList: vi.fn(),
  },
}));

const CLEANUP_RESPONSE: CleanupListResponse = {
  items: [
    {
      kind: "missing_summary",
      concept_id: "c-1",
      name: "零拷贝",
      note_path: "concepts/zero-copy.md",
      detail: "简介为空，需补充一句话定义",
    },
    {
      kind: "missing_evidence",
      concept_id: "c-2",
      name: "顺序写盘",
      note_path: "concepts/seq-io.md",
      detail: "当前无来源证据（0 条）",
    },
    {
      kind: "isolated_node",
      concept_id: "c-3",
      name: "孤立概念甲",
      note_path: "concepts/iso-1.md",
      detail: "未与任何其他概念建立关系",
    },
    {
      kind: "stale_updated",
      concept_id: "c-4",
      name: "陈旧概念乙",
      note_path: "concepts/stale.md",
      detail: "已 120 天未更新（上次 2026-08-10）",
    },
    {
      kind: "isolated_subgraph",
      concept_id: "c-5",
      name: "碎片节点丙",
      note_path: "concepts/sub-1.md",
      detail: "所在连通子图仅 2 个节点，未接入主图",
    },
  ],
  total: 5,
  scanned_at: "2026-12-09T00:00:00Z",
};

function renderDrawer(props?: { onClose?: () => void; onOpenCertified?: (id: string) => void }) {
  const onClose = props?.onClose ?? vi.fn();
  const onOpenCertified = props?.onOpenCertified ?? vi.fn();
  render(
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <CleanupListDrawer open onClose={onClose} onOpenCertified={onOpenCertified} />
    </QueryClientProvider>,
  );
  return { onClose, onOpenCertified };
}

describe("M24 CleanupListDrawer", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders all 5 cleanup kinds with plain-Chinese labels and deterministic detail, and jumps via 去处理", async () => {
    vi.mocked(apiClient.fetchCleanupList).mockResolvedValue(CLEANUP_RESPONSE);
    const user = userEvent.setup();
    const { onClose, onOpenCertified } = renderDrawer();

    const rows = await screen.findAllByTestId("cleanup-item-row");
    expect(rows).toHaveLength(5);

    for (const label of ["缺简介", "缺证据", "孤立点", "久未更新", "碎片子图"]) {
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
    // UI-CHECKLIST #15：正文不泄露底层枚举黑话
    expect(screen.queryByText("isolated_node")).toBeNull();
    expect(screen.queryByText("isolated_subgraph")).toBeNull();
    expect(screen.queryByText("missing_summary")).toBeNull();

    expect(screen.getByText("简介为空，需补充一句话定义")).not.toBeNull();
    expect(screen.getByText("已 120 天未更新（上次 2026-08-10）")).not.toBeNull();
    expect(screen.getByText("所在连通子图仅 2 个节点，未接入主图")).not.toBeNull();

    await user.click(screen.getByTestId("btn-cleanup-fix-missing_summary-c-1"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenCertified).toHaveBeenCalledWith("c-1");
  });

  it("renders honest error with retry and true empty states, and refresh button triggers rescan", async () => {
    vi.mocked(apiClient.fetchCleanupList).mockRejectedValueOnce(new Error("扫描服务暂不可用"));
    const user = userEvent.setup();
    renderDrawer();

    expect(await screen.findByTestId("cleanup-scan-error")).not.toBeNull();
    expect(screen.queryByTestId("cleanup-empty")).toBeNull();

    vi.mocked(apiClient.fetchCleanupList).mockResolvedValueOnce({
      items: [],
      total: 0,
      scanned_at: "2026-12-09T00:00:00Z",
    });
    await user.click(screen.getByTestId("cleanup-scan-error-retry"));
    expect(await screen.findByTestId("cleanup-empty")).not.toBeNull();

    vi.mocked(apiClient.fetchCleanupList).mockResolvedValueOnce(CLEANUP_RESPONSE);
    await user.click(screen.getByTestId("btn-refresh-cleanup"));
    await waitFor(() => {
      expect(screen.getAllByTestId("cleanup-item-row")).toHaveLength(5);
    });
    expect(
      within(screen.getByTestId("cleanup-section-isolated_node")).getByText("孤立概念甲"),
    ).not.toBeNull();
  });
});
