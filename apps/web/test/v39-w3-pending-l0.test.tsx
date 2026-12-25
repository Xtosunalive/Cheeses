// @vitest-environment happy-dom
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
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
    getPendingConceptDetail: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(async () => ({ items: [] })),
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    listConcepts: vi.fn(async () => ({ items: [], total: 0 })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

function makePendingDetail(
  overrides: Partial<PendingConceptDetailResponse> = {},
): PendingConceptDetailResponse {
  return {
    pending_key: "幂等性",
    name: "幂等性",
    certification: "pending",
    ready_to_confirm: true,
    evidence: [
      {
        document_id: "doc-1",
        relative_path: "notes/a.md",
        content_hash: "sha256:a",
        locator: "L5",
        excerpt: "幂等性确保重复请求不会产生额外副作用。",
        source_exists: true,
        source_status: "synced",
      },
    ],
    ...overrides,
  };
}

describe("v3.9 W3 PendingConceptDetail L0 简介预填与防覆盖", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("后端带回 L0 draft_summary 时预填简介，且要点留空可直接确认", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: "确保重复执行结果一致的接口语义。" }),
    );
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: {
        id: "c-idem",
        name: "幂等性",
        summary: "确保重复执行结果一致的接口语义。",
        key_points: [],
        aliases: [],
        tags: [],
        domain_ids: ["default"],
        properties: {},
        certification: "certified",
        lifecycle: "active",
        format_status: "valid",
        note_path: "concepts/幂等性.md",
        ontology_version: 1,
        evidence: [],
      },
      file_sha256: "sha256:idem",
      ontology_version: 1,
    });

    const onConfirmed = vi.fn();
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="幂等性"
            onConfirmed={onConfirmed}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const summaryInput = (await screen.findByTestId(
      "pending-summary-input",
    )) as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("确保重复执行结果一致的接口语义。");

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        pending_key: "幂等性",
        summary: "确保重复执行结果一致的接口语义。",
        key_points: [],
      }),
    );
    expect(onConfirmed).toHaveBeenCalledWith("c-idem");
  });

  it("用户手工修改简介后即使触发 query refetch 也绝不覆盖用户草稿", async () => {
    vi.mocked(apiClient.getPendingConceptDetail)
      .mockResolvedValueOnce(makePendingDetail({ draft_summary: "初始 L0 预填" }))
      .mockResolvedValueOnce(makePendingDetail({ draft_summary: "后端刷新后的 L0" }));

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="幂等性"
            onConfirmed={vi.fn()}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const summaryInput = (await screen.findByTestId(
      "pending-summary-input",
    )) as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("初始 L0 预填");

    await user.clear(summaryInput);
    await user.type(summaryInput, "用户手改后的简介");

    await qc.invalidateQueries({ queryKey: queryKeys.pendingConceptDetail("幂等性") });
    await waitFor(() => {
      expect(apiClient.getPendingConceptDetail).toHaveBeenCalledTimes(2);
    });

    expect(summaryInput.value).toBe("用户手改后的简介");
  });

  it("无 draft_summary 时自然留空不报错", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    const qc = createInteractiveQueryClient();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="幂等性"
            onConfirmed={vi.fn()}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const summaryInput = (await screen.findByTestId(
      "pending-summary-input",
    )) as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("");
    expect(screen.queryByTestId("pending-form-error")).toBeNull();
  });

  it("确认提交失败时绝不清空用户已编辑的草稿", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: "初始 L0" }),
    );
    vi.mocked(apiClient.confirmConcept).mockRejectedValue(
      new ApiClientError(500, "INTERNAL_ERROR", "落盘失败"),
    );

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="幂等性"
            onConfirmed={vi.fn()}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const summaryInput = (await screen.findByTestId(
      "pending-summary-input",
    )) as HTMLTextAreaElement;
    await user.type(summaryInput, "追加说明");
    await user.click(screen.getByTestId("btn-confirm-concept"));

    await screen.findByTestId("pending-form-error");
    expect(summaryInput.value).toBe("初始 L0追加说明");
  });

  it("确认成功后即使组件尚未卸载，也绝不重拉已删除的 pendingConceptDetail（防 404 竞态）", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: "已就绪 L0 简介" }),
    );
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: { id: "c-confirmed-1" },
    } as never);

    const onConfirmed = vi.fn();
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="幂等性"
            onConfirmed={onConfirmed}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("pending-summary-input");
    expect(apiClient.getPendingConceptDetail).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(onConfirmed).toHaveBeenCalledWith("c-confirmed-1");
    });

    // 组件尚未卸载期间等待一个微任务周期，确认零二次拉取
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(apiClient.getPendingConceptDetail).toHaveBeenCalledTimes(1);

    unmount();
    expect(qc.getQueryData(queryKeys.pendingConceptDetail("幂等性"))).toBeUndefined();
  });
});
