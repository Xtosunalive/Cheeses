// @vitest-environment happy-dom
import { QuickCreateConceptForm } from "@/features/sources/QuickCreateConceptForm";
import { ApiClientError, apiClient } from "@/lib/api-client";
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
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    listConcepts: vi.fn(async () => ({ items: [], total: 0 })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

vi.mock("@/lib/api-client-v38", () => ({
  v38ApiClient: {
    getDocumentSummaryAtLine: vi.fn(),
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
    l1_gaps: [],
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

describe("v3.9 W3 QuickCreateConceptForm L0 自动预填与防串态", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("L0 ready 时自动预填简介（截断至 MAX_SUMMARY_LENGTH），可修改且要点留空可提交", async () => {
    const longL0 = "甲".repeat(MAX_SUMMARY_LENGTH + 15);
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "ready", l0: longL0 }),
    );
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

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(summaryInput.value).toBe("甲".repeat(MAX_SUMMARY_LENGTH));
    });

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

  it("无 L0（no_match）或接口异常时自然留空且不弹错误提示", async () => {
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValueOnce(
      makeSummaryResponse({ status: "no_match", l0: null }),
    );

    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(1);
    });
    expect(summaryInput.value).toBe("");
    expect(screen.queryByTestId("quick-create-form-error")).toBeNull();

    cleanup();
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockRejectedValueOnce(
      new Error("network failed"),
    );

    renderForm({ documentId: "doc-err" });
    const summaryInput2 = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(v38ApiClient.getDocumentSummaryAtLine).toHaveBeenCalledTimes(2);
    });
    expect(summaryInput2.value).toBe("");
    expect(screen.queryByTestId("quick-create-form-error")).toBeNull();
  });

  it("用户先手工输入简介后迟到的 L0 响应绝不覆盖", async () => {
    const slow = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockReturnValue(slow.promise);

    const user = userEvent.setup();
    renderForm();

    const summaryInput = (await screen.findByTestId(
      "quick-create-summary-input",
    )) as HTMLTextAreaElement;
    await user.type(summaryInput, "用户先输入的草稿");

    await act(async () => {
      slow.resolve(makeSummaryResponse({ status: "ready", l0: "迟到的 L0 摘要" }));
      await slow.promise;
    });

    expect(summaryInput.value).toBe("用户先输入的草稿");
  });

  it("切文档或切行时旧请求迟到响应被拦截不串态", async () => {
    const req1 = deferred<ContextLayerSummary>();
    const req2 = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine)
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

    // 旧文档迟到响应到达后应被丢弃，不能覆盖新文档 L0
    await act(async () => {
      req1.resolve(makeSummaryResponse({ document_id: "doc-1", status: "ready", l0: "旧文档 L0" }));
      await req1.promise;
    });
    expect(summaryInput.value).toBe("新文档 L0");
  });

  it("提交失败时不清空用户草稿", async () => {
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValue(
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
});
