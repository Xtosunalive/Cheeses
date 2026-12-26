// @vitest-environment happy-dom
import { QuickCreateConceptForm } from "@/features/sources/QuickCreateConceptForm";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { bumpLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { ToastApiBinding } from "@/lib/toast";
import { type ContextLayerSummary, MAX_SUMMARY_LENGTH } from "@cheeses/shared";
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
    createConcept: vi.fn(),
    getAiStatus: vi.fn(),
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

function makeSummaryResponse(overrides: Partial<ContextLayerSummary> = {}): ContextLayerSummary {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    relative_path: "notes/a.md",
    start_line: 1,
    end_line: 10,
    content_hash: "sha256:a",
    passage_hash: "sha256:p1",
    status: "ready",
    l0: "默认 L0 摘要",
    l1_facts: [],
    citations: [],
    ...overrides,
  };
}

function renderForm(props: Partial<React.ComponentProps<typeof QuickCreateConceptForm>> = {}) {
  const qc = createInteractiveQueryClient();
  const defaultProps: React.ComponentProps<typeof QuickCreateConceptForm> = {
    initialName: "幂等性",
    documentId: "doc-1",
    relativePath: "notes/a.md",
    contentHash: "sha256:a",
    lineNo: 5,
    excerpt: "保证重复请求结果一致。",
    onCreated: vi.fn(),
    onCancel: vi.fn(),
  };
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        <QuickCreateConceptForm {...defaultProps} {...props} />
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("v3.10 W3 QuickCreateConceptForm 按需简介生成、打字作废与重新生成", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("自动发起 force: false 生成、展示轻 loading、截断填入并支持修改提交", async () => {
    const longL0 = "甲".repeat(MAX_SUMMARY_LENGTH + 15);
    const pending = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockReturnValueOnce(pending.promise);
    vi.mocked(apiClient.createConcept).mockResolvedValue({
      concept: {
        id: "c-1",
        name: "幂等性",
        summary: "已修改简介",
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
      file_sha256: "sha256:c1",
      ontology_version: 1,
    });

    const onCreated = vi.fn();
    const user = userEvent.setup();
    renderForm({ onCreated });

    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledWith(
      "doc-1",
      { line: 5, force: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText("生成中…")).toBeTruthy();

    await act(async () => {
      pending.resolve(makeSummaryResponse({ status: "ready", l0: longL0 }));
      await pending.promise;
    });

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(summaryInput.value).toBe("甲".repeat(MAX_SUMMARY_LENGTH));
    });
    expect(screen.queryByText("生成中…")).toBeNull();
    expect(screen.getByTestId("quick-create-summary-regenerate")).toBeTruthy();

    await user.clear(summaryInput);
    await user.type(summaryInput, "已修改简介");
    await user.click(screen.getByTestId("btn-submit-quick-create-concept"));

    await waitFor(() => {
      expect(apiClient.createConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.createConcept).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        name: "幂等性",
        summary: "已修改简介",
        key_points: [],
      }),
    );
    expect(onCreated).toHaveBeenCalledWith("c-1", "幂等性");
  });

  it("unauthorized 或 no_match 时静默留空且不展示重新生成按钮；failed 或网络失败不阻断手填", async () => {
    for (const status of ["unauthorized", "no_match"] as const) {
      vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValueOnce(
        makeSummaryResponse({ status, l0: null }),
      );
      renderForm({ documentId: `doc-${status}` });

      const summaryInput = (await screen.findByTestId(
        "quick-create-summary-input",
      )) as HTMLTextAreaElement;
      await waitFor(() => {
        expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalled();
      });
      expect(summaryInput.value).toBe("");
      expect(screen.queryByTestId("quick-create-form-error")).toBeNull();
      expect(screen.queryByTestId("quick-create-summary-regenerate")).toBeNull();
      cleanup();
      vi.clearAllMocks();
    }

    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockRejectedValueOnce(
      new Error("network failed"),
    );
    renderForm({ documentId: "doc-err" });
    const summaryInput2 = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(summaryInput2.value).toBe("");
    expect(screen.queryByTestId("quick-create-form-error")).toBeNull();
  });

  it("用户先手工输入简介立即 abort 在途请求且迟到响应绝不覆盖", async () => {
    const slow = deferred<ContextLayerSummary>();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockImplementation((_doc, _p, opts) => {
      capturedSignal = opts?.signal;
      return slow.promise;
    });

    const user = userEvent.setup();
    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await user.type(summaryInput, "用户先输入的草稿");

    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.queryByText("生成中…")).toBeNull();

    await act(async () => {
      slow.resolve(makeSummaryResponse({ status: "ready", l0: "迟到的 L0 摘要" }));
      await slow.promise;
    });

    expect(summaryInput.value).toBe("用户先输入的草稿");
  });

  it("点击重新生成发送 force: true 覆盖简介，期间用户打字同样立即作废不覆盖", async () => {
    const regenSlow = deferred<ContextLayerSummary>();
    let regenSignal: AbortSignal | undefined;
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine)
      .mockResolvedValueOnce(makeSummaryResponse({ status: "ready", l0: "初次生成简介" }))
      .mockResolvedValueOnce(makeSummaryResponse({ status: "ready", l0: "重新生成后的简介" }))
      .mockImplementationOnce((_doc, _p, opts) => {
        regenSignal = opts?.signal;
        return regenSlow.promise;
      });

    const user = userEvent.setup();
    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(summaryInput.value).toBe("初次生成简介");
    });

    const regenBtn = screen.getByTestId("quick-create-summary-regenerate");
    expect(regenBtn.getAttribute("aria-label")).toBe("重新生成");
    await user.click(regenBtn);

    await waitFor(() => {
      expect(summaryInput.value).toBe("重新生成后的简介");
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenNthCalledWith(
      2,
      "doc-1",
      { line: 5, force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // 再次点击重新生成后立即打字，作废在途重算请求且不覆盖手写
    await user.click(regenBtn);
    await user.type(summaryInput, "手写抢占");
    expect(regenSignal?.aborted).toBe(true);

    await act(async () => {
      regenSlow.resolve(makeSummaryResponse({ status: "ready", l0: "不应覆盖的迟到重算" }));
      await regenSlow.promise;
    });
    expect(summaryInput.value).toBe("重新生成后的简介手写抢占");
  });

  it("切文档/切行或切库时旧请求迟到响应被拦截不串态", async () => {
    const req1 = deferred<ContextLayerSummary>();
    const req2 = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine)
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const qc = createInteractiveQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <QuickCreateConceptForm
            initialName="概念A"
            documentId="doc-1"
            relativePath="notes/1.md"
            contentHash="sha256:1"
            lineNo={10}
            excerpt="第一段"
            onCreated={vi.fn()}
            onCancel={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <QuickCreateConceptForm
            initialName="概念A"
            documentId="doc-2"
            relativePath="notes/2.md"
            contentHash="sha256:2"
            lineNo={20}
            excerpt="第二段"
            onCreated={vi.fn()}
            onCancel={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await act(async () => {
      req2.resolve(makeSummaryResponse({ document_id: "doc-2", status: "ready", l0: "新文档 L0" }));
      await req2.promise;
    });

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("新文档 L0");

    await act(async () => {
      req1.resolve(makeSummaryResponse({ document_id: "doc-1", status: "ready", l0: "旧文档 L0" }));
      await req1.promise;
    });
    expect(summaryInput.value).toBe("新文档 L0");

    // 切库时旧库迟到响应同样丢弃
    const req3 = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockReturnValueOnce(req3.promise);
    await userEvent.setup().click(screen.getByTestId("quick-create-summary-regenerate"));
    bumpLibraryGeneration();
    await act(async () => {
      req3.resolve(makeSummaryResponse({ document_id: "doc-2", status: "ready", l0: "旧库迟到" }));
      await req3.promise;
    });
    expect(summaryInput.value).toBe("新文档 L0");
  });

  it("提交失败时不清空用户草稿", async () => {
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "ready", l0: "自动预填 L0" }),
    );
    vi.mocked(apiClient.createConcept).mockRejectedValue(
      new ApiClientError(500, "INTERNAL_ERROR", "写入失败"),
    );

    const user = userEvent.setup();
    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(summaryInput.value).toBe("自动预填 L0");
    });

    await user.type(summaryInput, "补充内容");
    await user.click(screen.getByTestId("btn-submit-quick-create-concept"));

    await screen.findByTestId("quick-create-form-error");
    expect(summaryInput.value).toBe("自动预填 L0补充内容");
  });

  it("先打字中止首次预填后，模型可用且出处可读时保留重新生成按钮并支持 force: true 重算填入", async () => {
    const slow = deferred<ContextLayerSummary>();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine)
      .mockImplementationOnce((_doc, _p, opts) => {
        capturedSignal = opts?.signal;
        return slow.promise;
      })
      .mockResolvedValueOnce(makeSummaryResponse({ status: "ready", l0: "主动重算后的 L0 摘要" }));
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
    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await user.type(summaryInput, "手写草稿");

    expect(capturedSignal?.aborted).toBe(true);
    expect(summaryInput.value).toBe("手写草稿");
    // 仅发起 1 次只读零调模探测，不重复发起 POST 生成
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    expect(apiClient.getAiStatus).toHaveBeenCalledTimes(1);
    expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(1);

    const regenBtn = await screen.findByTestId("quick-create-summary-regenerate");
    expect(regenBtn.getAttribute("aria-label")).toBe("重新生成");
    expect(summaryInput.value).toBe("手写草稿");

    await act(async () => {
      slow.resolve(makeSummaryResponse({ status: "ready", l0: "迟到结果" }));
      await slow.promise;
    });
    expect(summaryInput.value).toBe("手写草稿");

    await user.click(regenBtn);
    await waitFor(() => {
      expect(summaryInput.value).toBe("主动重算后的 L0 摘要");
    });
    expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenNthCalledWith(
      2,
      "doc-1",
      { line: 5, force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("先打字中止首次预填后，模型未配置或文档已排除时仍不显示重新生成按钮", async () => {
    const slowUnauth = deferred<ContextLayerSummary>();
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
    renderForm({ documentId: "doc-unauth-typing" });

    const input1 = (await screen.findByTestId("quick-create-summary-input")) as HTMLTextAreaElement;
    await user.type(input1, "未配模型手写");
    await waitFor(() => {
      expect(apiClient.getAiStatus).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("quick-create-summary-regenerate")).toBeNull();
    cleanup();
    vi.clearAllMocks();

    const slowExcluded = deferred<ContextLayerSummary>();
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

    renderForm({ documentId: "doc-excluded-typing" });
    const input2 = (await screen.findByTestId("quick-create-summary-input")) as HTMLTextAreaElement;
    await user.type(input2, "排除文档手写");
    await waitFor(() => {
      expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("quick-create-summary-regenerate")).toBeNull();
  });
});
