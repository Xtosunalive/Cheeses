// @vitest-environment happy-dom
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type { ContextLayerSummary, PendingConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
    getAiStatus: vi.fn(),
    listDomains: vi.fn(async () => ({ items: [] })),
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    listConcepts: vi.fn(async () => ({ items: [], total: 0 })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

vi.mock("@/lib/api-client-v38", () => ({
  v38ApiClient: {
    getDocumentSummaryAtLine: vi.fn(),
    generateDocumentSummaryAtLine: vi.fn(),
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function makeSummaryResponse(overrides: Partial<ContextLayerSummary> = {}): ContextLayerSummary {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    relative_path: "notes/a.md",
    start_line: 12,
    end_line: 15,
    content_hash: "sha256:a",
    passage_hash: "sha256:p1",
    status: "ready",
    l0: "按需生成的 L0 简介",
    l1_facts: [],
    citations: [],
    ...overrides,
  };
}

describe("v3.9–v3.10 W3 PendingConceptDetail 按需 L0 简介预填、打字作废与重新生成", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("后端带回 L0 draft_summary 时立即预填且不自动发 generate，支持点击重新生成（force: true）", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({
        draft_summary: "确保重复执行结果一致的接口语义。",
        evidence: [
          {
            document_id: "doc-1",
            relative_path: "notes/a.md",
            content_hash: "sha256:a",
            locator: "L12-L15",
            excerpt: "幂等性确保重复请求不会产生额外副作用。",
            source_exists: true,
            source_status: "synced",
          },
        ],
      }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ l0: "重新生成的幂等性简介" }),
    );
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: {
        id: "c-idem",
        name: "幂等性",
        summary: "重新生成的幂等性简介",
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
    expect(v38ApiClient.generateDocumentSummaryAtLine).not.toHaveBeenCalled();

    const regenBtn = screen.getByTestId("pending-summary-regenerate");
    expect(regenBtn.getAttribute("aria-label")).toBe("重新生成");
    await user.click(regenBtn);

    await waitFor(() => {
      expect(summaryInput.value).toBe("重新生成的幂等性简介");
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledWith(
      "doc-1",
      { line: 12, force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        pending_key: "幂等性",
        summary: "重新生成的幂等性简介",
        key_points: [],
      }),
    );
    expect(onConfirmed).toHaveBeenCalledWith("c-idem");
  });

  it("draft_summary 为空时按可见首条出处自动按需生成，refetch 不重复触发且不覆盖用户打字", async () => {
    const pendingGen = deferred<ContextLayerSummary>();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({
        draft_summary: undefined,
        evidence: [
          {
            document_id: "doc-1",
            relative_path: "notes/a.md",
            content_hash: "sha256:a",
            locator: "L12-L15",
            excerpt: "幂等性确保重复请求不会产生额外副作用。",
            source_exists: true,
            source_status: "synced",
          },
        ],
      }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockReturnValueOnce(pendingGen.promise);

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

    await screen.findByTestId("pending-summary-input");
    await waitFor(() => {
      expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledWith(
      "doc-1",
      { line: 12, force: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText("生成中…")).toBeTruthy();

    await act(async () => {
      pendingGen.resolve(makeSummaryResponse({ l0: "按需自动填入的简介" }));
      await pendingGen.promise;
    });

    const summaryInput = screen.getByTestId("pending-summary-input") as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("按需自动填入的简介");
    expect(screen.queryByText("生成中…")).toBeNull();

    await user.clear(summaryInput);
    await user.type(summaryInput, "用户手改后的简介");

    await qc.invalidateQueries({ queryKey: queryKeys.pendingConceptDetail("幂等性") });
    await waitFor(() => {
      expect(apiClient.getPendingConceptDetail).toHaveBeenCalledTimes(2);
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    expect(summaryInput.value).toBe("用户手改后的简介");
  });

  it("用户先打字立即作废在途按需生成，unauthorized/no_match 静默留空且隐藏重新生成按钮", async () => {
    const slow = deferred<ContextLayerSummary>();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockImplementation((_doc, _p, opts) => {
      capturedSignal = opts?.signal;
      return slow.promise;
    });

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
    await user.type(summaryInput, "先手打字内容");
    expect(capturedSignal?.aborted).toBe(true);

    await act(async () => {
      slow.resolve(makeSummaryResponse({ l0: "迟到的生成结果" }));
      await slow.promise;
    });
    expect(summaryInput.value).toBe("先手打字内容");

    cleanup();
    vi.clearAllMocks();

    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ status: "unauthorized", l0: null }),
    );
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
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

    const summaryInput2 = (await screen.findByTestId(
      "pending-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(summaryInput2.value).toBe("");
    expect(screen.queryByTestId("pending-form-error")).toBeNull();
    expect(screen.queryByTestId("pending-summary-regenerate")).toBeNull();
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

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(apiClient.getPendingConceptDetail).toHaveBeenCalledTimes(1);

    unmount();
    expect(qc.getQueryData(queryKeys.pendingConceptDetail("幂等性"))).toBeUndefined();
  });

  it("首次预填未返回时先打字，模型可用且出处可读则保留重新生成按钮并支持 force: true 重算填入", async () => {
    const slow = deferred<ContextLayerSummary>();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine)
      .mockImplementationOnce((_doc, _p, opts) => {
        capturedSignal = opts?.signal;
        return slow.promise;
      })
      .mockResolvedValueOnce(makeSummaryResponse({ l0: "待确认主动重算简介" }));
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [
        {
          task: "chat",
          base_url: "http://127.0.0.1:11434/v1",
          model: "mock-chat-7b",
          api_key_var: "",
          api_key_configured: true,
          enabled: true,
        },
      ],
      last_run: null,
      pending_delta_docs_count: 0,
    });
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ status: "not_generated", l0: null }),
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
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
    await user.type(summaryInput, "待确认手写草稿");

    expect(capturedSignal?.aborted).toBe(true);
    expect(summaryInput.value).toBe("待确认手写草稿");
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    expect(apiClient.getAiStatus).toHaveBeenCalledTimes(1);
    expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(1);

    const regenBtn = await screen.findByTestId("pending-summary-regenerate");
    expect(regenBtn.getAttribute("aria-label")).toBe("重新生成");
    expect(summaryInput.value).toBe("待确认手写草稿");

    await act(async () => {
      slow.resolve(makeSummaryResponse({ l0: "迟到生成结果" }));
      await slow.promise;
    });
    expect(summaryInput.value).toBe("待确认手写草稿");

    await user.click(regenBtn);
    await waitFor(() => {
      expect(summaryInput.value).toBe("待确认主动重算简介");
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenNthCalledWith(
      2,
      "doc-1",
      { line: 5, force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("首次预填未返回时先打字，模型未配或文档排除时仍隐藏重新生成按钮", async () => {
    const slowUnauth = deferred<ContextLayerSummary>();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockReturnValueOnce(slowUnauth.promise);
    vi.mocked(apiClient.getAiStatus).mockResolvedValueOnce({
      models: [
        {
          task: "chat",
          base_url: "",
          model: "",
          api_key_var: "",
          api_key_configured: false,
          enabled: false,
        },
      ],
      last_run: null,
      pending_delta_docs_count: 0,
    });
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ status: "not_generated", l0: null }),
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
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

    const input1 = (await screen.findByTestId("pending-summary-input")) as HTMLTextAreaElement;
    await user.type(input1, "未配模型草稿");
    await waitFor(() => {
      expect(apiClient.getAiStatus).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("pending-summary-regenerate")).toBeNull();
    cleanup();
    vi.clearAllMocks();

    const slowExcluded = deferred<ContextLayerSummary>();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(
      makePendingDetail({ draft_summary: undefined }),
    );
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockReturnValueOnce(slowExcluded.promise);
    vi.mocked(apiClient.getAiStatus).mockResolvedValueOnce({
      models: [
        {
          task: "chat",
          base_url: "http://127.0.0.1:11434/v1",
          model: "mock-chat-7b",
          api_key_var: "",
          api_key_configured: true,
          enabled: true,
        },
      ],
      last_run: null,
      pending_delta_docs_count: 0,
    });
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ status: "no_match", l0: null }),
    );

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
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

    const input2 = (await screen.findByTestId("pending-summary-input")) as HTMLTextAreaElement;
    await user.type(input2, "排除文档草稿");
    await waitFor(() => {
      expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("pending-summary-regenerate")).toBeNull();
  });
});
