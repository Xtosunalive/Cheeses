// @vitest-environment happy-dom
import { PassageSummaryCollapse } from "@/features/search/PassageSummaryCollapse";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
import { SearchWorkbenchView } from "@/features/search/SearchWorkbenchView";
import { useSearchWorkbench } from "@/features/search/useSearchWorkbench";
import { apiClient } from "@/lib/api-client";
import { bumpLibraryGeneration } from "@/lib/api-client-core";
import { passagesApiClient } from "@/lib/api-client-passages";
import { v38ApiClient } from "@/lib/api-client-v38";
import type {
  ContextLayerSummary,
  PassageRecord,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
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
    getDocumentDetail: vi.fn(async () => ({
      document: { id: "doc-1", relative_path: "notes/demo.md" },
      content_markdown: "# Demo\n\n正文",
      wikilinks: [],
      mentioned_concepts: [],
      source_tags: [],
      resolved_domains: [],
      ai_policy_decision: { allowed: true },
    })),
    search: vi.fn(async () => ({ concepts: [], documents: [] })),
    listDomains: vi.fn(async () => ({ domains: [] })),
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    getConceptDetail: vi.fn(async () => null),
  },
}));

vi.mock("@/lib/api-client-passages", () => ({
  passagesApiClient: {
    searchScoped: vi.fn(async () => ({
      documents: [],
      concepts: [],
      documents_next_cursor: null,
      concepts_next_cursor: null,
    })),
    searchPassages: vi.fn(async () => ({
      items: [],
      total: 0,
      next_cursor: null,
      cursor_invalidated: false,
    })),
    getPassageContext: vi.fn(async () => ({ before: [], after: [] })),
    getPassageFollowups: vi.fn(async () => ({ passage_id: "p-1", items: [], total: 0 })),
  },
}));

vi.mock("@/lib/api-client-v38", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client-v38")>();
  return {
    ...actual,
    v38ApiClient: {
      generatePassageSummary: vi.fn(),
    },
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePassage(overrides: Partial<PassageRecord> = {}): PassageRecord {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    source_root: "default",
    relative_path: "notes/demo.md",
    dir_path: "notes",
    document_title: "排练厅复查记录",
    heading_path: ["复查"],
    passage_kind: "prose",
    block_id: null,
    start_line: 14,
    end_line: 18,
    char_count: 36,
    passage_hash: "hash-1",
    anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
    event_date: "2026-12-18",
    ordinal: 0,
    content: "编号 P18 打印队列在早晚班均出现重复投递。",
    match_mode: "same_passage",
    pii_tagged: false,
    followup_count: 0,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<ContextLayerSummary> = {}): ContextLayerSummary {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    relative_path: "notes/demo.md",
    start_line: 14,
    end_line: 18,
    content_hash: "c-hash-1",
    passage_hash: "hash-1",
    status: "ready",
    l0: "P18 重复出票根因为任务重发，关闭重发后十次复验通过。",
    l1_facts: ["早晚班均复现 P18 重复出票", "关闭自动重发后连续验证十次通过"],
    citations: [
      {
        document_id: "doc-1",
        relative_path: "notes/demo.md",
        start_line: 14,
        end_line: 18,
        passage_hash: "hash-1",
      },
      {
        document_id: "doc-1",
        relative_path: "notes/demo.md",
        start_line: 20,
        end_line: 20,
        passage_hash: "hash-1b",
      },
    ],
    ...overrides,
  };
}

describe("v3.8–v3.10 W3 搜索路由标识、向量降级提示与按需 AI 折叠摘要", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders recall_source badge without raw scores and hides when absent", () => {
    const qc = createInteractiveQueryClient();
    const ftsPassage = makePassage({ passage_id: "p-fts", recall_source: "fts" });
    const semPassage = makePassage({ passage_id: "p-sem", recall_source: "semantic" });
    const plainPassage = makePassage({ passage_id: "p-plain" });

    render(
      <QueryClientProvider client={qc}>
        <div>
          <SearchPassageCard passage={ftsPassage} onOpenDocument={vi.fn()} />
          <SearchPassageCard passage={semPassage} onOpenDocument={vi.fn()} />
          <SearchPassageCard passage={plainPassage} onOpenDocument={vi.fn()} />
        </div>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("passage-recall-source-p-fts").textContent).toBe("精准匹配");
    expect(screen.getByTestId("passage-recall-source-p-sem").textContent).toBe("语义补全");
    expect(screen.queryByTestId("passage-recall-source-p-plain")).toBeNull();
    expect(v38ApiClient.generatePassageSummary).not.toHaveBeenCalled();

    const fullText = document.body.textContent ?? "";
    expect(fullText).not.toMatch(/cosine|RRF|similarity|0\.\d{2}/i);
  });

  it("shows vector degraded alert only for endpoint failure reasons when passages section is visible", async () => {
    const passage = makePassage({ passage_id: "p-deg", recall_source: "fts" });
    const endpointReasons: PassageSearchDegradedReason[] = [
      "embedding_endpoint_unreachable",
      "embedding_endpoint_timeout",
      "embedding_endpoint_error",
      "embedding_pii_blocked",
    ];

    for (const reason of endpointReasons) {
      vi.mocked(passagesApiClient.searchPassages).mockResolvedValueOnce({
        items: [passage],
        total: 1,
        next_cursor: null,
        cursor_invalidated: false,
        recall_route: "fts_only",
        degraded_reason: reason,
      });

      const qc = createInteractiveQueryClient();
      const user = userEvent.setup();
      render(
        <QueryClientProvider client={qc}>
          <SearchWorkbenchView
            initialQuery="人像"
            onOpenConcept={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const alert = await screen.findByTestId("search-vector-degraded-alert");
      expect(alert.textContent).toContain("语义搜索暂时不可用，已切换为关键词匹配");

      const scopeSeg = screen.getByTestId("search-scope-segmented");
      await user.click(within(scopeSeg).getByText("概念"));
      expect(screen.queryByTestId("search-vector-degraded-alert")).toBeNull();
      cleanup();
    }

    for (const nonAlertReason of [
      "embedding_not_configured",
      "embedding_not_enabled",
    ] as PassageSearchDegradedReason[]) {
      vi.mocked(passagesApiClient.searchPassages).mockResolvedValueOnce({
        items: [passage],
        total: 1,
        next_cursor: null,
        cursor_invalidated: false,
        recall_route: "fts_only",
        degraded_reason: nonAlertReason,
      });

      const qc = createInteractiveQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <SearchWorkbenchView
            initialQuery="人像"
            onOpenConcept={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await screen.findByTestId("search-passage-card-p-deg");
      expect(screen.queryByTestId("search-vector-degraded-alert")).toBeNull();
      cleanup();
    }
  });

  it("resets passageDegradedReason when query is cleared or refreshed", async () => {
    const qc = createInteractiveQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    vi.mocked(passagesApiClient.searchPassages)
      .mockResolvedValueOnce({
        items: [makePassage()],
        total: 1,
        next_cursor: null,
        degraded_reason: "embedding_endpoint_unreachable",
      })
      .mockResolvedValueOnce({
        items: [makePassage()],
        total: 1,
        next_cursor: null,
      });

    const { result } = renderHook(() => useSearchWorkbench("测试"), { wrapper });
    await waitFor(() => {
      expect(result.current.passageDegradedReason).toBe("embedding_endpoint_unreachable");
    });

    act(() => {
      result.current.refresh();
    });
    await waitFor(() => {
      expect(result.current.passageDegradedReason).toBeUndefined();
    });

    vi.mocked(passagesApiClient.searchPassages).mockResolvedValueOnce({
      items: [makePassage()],
      total: 1,
      next_cursor: null,
      degraded_reason: "embedding_endpoint_timeout",
    });
    act(() => {
      result.current.refresh();
    });
    await waitFor(() => {
      expect(result.current.passageDegradedReason).toBe("embedding_endpoint_timeout");
    });

    vi.useFakeTimers();
    act(() => {
      result.current.setQuery("");
    });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(result.current.passageDegradedReason).toBeUndefined();
    });
  });

  it("generates summary lazily on expand, supports force regenerate, stops card selection bubbling, and renders citations", async () => {
    const qc = createInteractiveQueryClient();
    const onSelect = vi.fn();
    const onOpenDocument = vi.fn();
    const passage = makePassage({ passage_id: "p-ready", recall_source: "semantic" });
    vi.mocked(v38ApiClient.generatePassageSummary)
      .mockResolvedValueOnce(makeSummary({ passage_id: "p-ready" }))
      .mockResolvedValueOnce(
        makeSummary({
          passage_id: "p-ready",
          l0: "重新生成的 L0 摘要",
          l1_facts: ["重新生成的要点一"],
        }),
      );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <SearchPassageCard passage={passage} onSelect={onSelect} onOpenDocument={onOpenDocument} />
      </QueryClientProvider>,
    );

    expect(v38ApiClient.generatePassageSummary).not.toHaveBeenCalled();
    expect(screen.queryByTestId("passage-summary-ready-p-ready")).toBeNull();

    await user.click(screen.getByTestId("passage-summary-trigger-p-ready"));

    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-ready")).toBeTruthy();
    });
    expect(v38ApiClient.generatePassageSummary).toHaveBeenCalledTimes(1);
    expect(v38ApiClient.generatePassageSummary).toHaveBeenCalledWith(
      "p-ready",
      { detail_level: "l1", force: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(onSelect).not.toHaveBeenCalled();

    expect(screen.getByText("P18 重复出票根因为任务重发，关闭重发后十次复验通过。")).toBeTruthy();
    expect(screen.getByText("早晚班均复现 P18 重复出票")).toBeTruthy();

    const mainCite0 = screen.getByTestId("passage-summary-cite-p-ready-0");
    expect(mainCite0.textContent).toBe("L14–L18");
    const mainCite1 = screen.getByTestId("passage-summary-cite-p-ready-1");
    expect(mainCite1.textContent).toBe("L20");

    await user.click(mainCite0);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-1", 14);

    // 点击纯图标「重新生成」按钮触发 force: true
    const regenBtn = screen.getByTestId("passage-summary-regenerate-p-ready");
    expect(regenBtn.getAttribute("aria-label")).toBe("重新生成");
    await user.click(regenBtn);

    await waitFor(() => {
      expect(screen.getByText("重新生成的 L0 摘要")).toBeTruthy();
    });
    expect(v38ApiClient.generatePassageSummary).toHaveBeenLastCalledWith(
      "p-ready",
      { detail_level: "l1", force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("renders loading and network error states with force: true retry", async () => {
    const pending = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generatePassageSummary)
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockReturnValueOnce(pending.promise);

    const user = userEvent.setup();
    render(<PassageSummaryCollapse passageId="p-err" onOpenDocument={vi.fn()} />);

    await user.click(screen.getByTestId("passage-summary-trigger-p-err"));
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-error-p-err")).toBeTruthy();
    });

    await user.click(screen.getByTestId("passage-summary-retry-query-p-err"));
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-generating-p-err")).toBeTruthy();
    });
    expect(screen.getByText("正在生成摘要，不影响查看原文")).toBeTruthy();
    expect(v38ApiClient.generatePassageSummary).toHaveBeenLastCalledWith(
      "p-err",
      { detail_level: "l1", force: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await act(async () => {
      pending.resolve(makeSummary({ passage_id: "p-err", status: "ready" }));
      await pending.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-err")).toBeTruthy();
    });
  });

  it("renders not_generated, generating, failed (with force retry), no_match, and unauthorized states", async () => {
    const user = userEvent.setup();

    const simpleCases: Array<{
      id: string;
      status: ContextLayerSummary["status"];
      testId: string;
      text: string;
    }> = [
      {
        id: "p-ng",
        status: "not_generated",
        testId: "passage-summary-not-generated-p-ng",
        text: "尚未生成摘要",
      },
      {
        id: "p-gen",
        status: "generating",
        testId: "passage-summary-generating-p-gen",
        text: "正在生成摘要，不影响查看原文",
      },
      {
        id: "p-nm",
        status: "no_match",
        testId: "passage-summary-no-match-p-nm",
        text: "当前文档已排除或暂无匹配摘要",
      },
      {
        id: "p-unauth",
        status: "unauthorized",
        testId: "passage-summary-unauthorized-p-unauth",
        text: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
      },
    ];

    for (const item of simpleCases) {
      vi.mocked(v38ApiClient.generatePassageSummary).mockResolvedValueOnce(
        makeSummary({
          passage_id: item.id,
          status: item.status,
          l0: null,
          l1_facts: [],
          citations: [],
        }),
      );
      render(<PassageSummaryCollapse passageId={item.id} onOpenDocument={vi.fn()} />);
      await user.click(screen.getByTestId(`passage-summary-trigger-${item.id}`));
      const el = await screen.findByTestId(item.testId);
      expect(el.textContent).toContain(item.text);
      cleanup();
    }

    vi.mocked(v38ApiClient.generatePassageSummary)
      .mockResolvedValueOnce(
        makeSummary({
          passage_id: "p-fail",
          document_id: "doc-fail",
          status: "failed",
          l0: null,
          l1_facts: [],
          citations: [],
          error_message: "上游模型超时",
          retryable: true,
        }),
      )
      .mockResolvedValueOnce(makeSummary({ passage_id: "p-fail", status: "ready" }));

    render(<PassageSummaryCollapse passageId="p-fail" onOpenDocument={vi.fn()} />);

    await user.click(screen.getByTestId("passage-summary-trigger-p-fail"));
    const failAlert = await screen.findByTestId("passage-summary-failed-p-fail");
    expect(failAlert.textContent).toContain("上游模型超时");

    await user.click(screen.getByTestId("passage-summary-retry-failed-p-fail"));
    await waitFor(() => {
      expect(v38ApiClient.generatePassageSummary).toHaveBeenLastCalledWith(
        "p-fail",
        { detail_level: "l1", force: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-fail")).toBeTruthy();
    });
    expect(apiClient.getDocumentDetail).not.toHaveBeenCalled();
  });

  it("resets summary collapse state and discards late responses when switching passages or libraries", async () => {
    const qc = createInteractiveQueryClient();
    const passageA = makePassage({ passage_id: "p-A", document_id: "doc-A" });
    const passageB = makePassage({ passage_id: "p-B", document_id: "doc-B" });
    const slowA = deferred<ContextLayerSummary>();

    vi.mocked(v38ApiClient.generatePassageSummary).mockReturnValueOnce(slowA.promise);

    const user = userEvent.setup();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel passage={passageA} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("passage-summary-trigger-p-A"));
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-generating-p-A")).toBeTruthy();
    });

    rerender(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel passage={passageB} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    await act(async () => {
      slowA.resolve(makeSummary({ passage_id: "p-A", l0: "原段 A 迟到摘要" }));
      await slowA.promise;
    });

    expect(screen.queryByText("原段 A 迟到摘要")).toBeNull();
    expect(screen.getByTestId("passage-summary-trigger-p-B")).toBeTruthy();
    expect(screen.queryByTestId("passage-summary-ready-p-B")).toBeNull();
    expect(v38ApiClient.generatePassageSummary).toHaveBeenCalledTimes(1);

    // 切库后旧库迟到响应同样丢弃
    const slowB = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generatePassageSummary).mockReturnValueOnce(slowB.promise);
    await user.click(screen.getByTestId("passage-summary-trigger-p-B"));
    bumpLibraryGeneration();
    await act(async () => {
      slowB.resolve(makeSummary({ passage_id: "p-B", l0: "旧库原段 B 摘要" }));
      await slowB.promise;
    });
    expect(screen.queryByText("旧库原段 B 摘要")).toBeNull();
  });

  it("still displays search-vector-degraded-alert on zero FTS hits when degradedReason is embedding_endpoint_unreachable", async () => {
    vi.mocked(passagesApiClient.searchPassages).mockResolvedValueOnce({
      items: [],
      total: 0,
      next_cursor: null,
      cursor_invalidated: false,
      recall_route: "fts_only",
      degraded_reason: "embedding_endpoint_unreachable",
    });

    const qc = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <SearchWorkbenchView
          initialQuery="无命中词"
          onOpenConcept={vi.fn()}
          onOpenDocument={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const alert = await screen.findByTestId("search-vector-degraded-alert");
    expect(alert.textContent).toContain("语义搜索暂时不可用，已切换为关键词匹配");
    expect(screen.queryByTestId("search-passages-section")).toBeNull();
  });

  it("localizes all raw backend summary error codes into readable Chinese without retired queue/consent jargon", async () => {
    const errorCases = [
      { raw: "AI_ENDPOINT_ERROR (502)", expected: "对话模型接口返回错误" },
      { raw: "AI_ENDPOINT_UNREACHABLE", expected: "无法连接到对话模型服务" },
      { raw: "AI_ENDPOINT_TIMEOUT", expected: "对话模型响应超时" },
      { raw: "pii_blocked", expected: "命中隐私保护规则" },
      { raw: "pii_guard_failed", expected: "隐私脱敏检查异常" },
      { raw: "source_mismatch", expected: "原文已发生变动" },
      { raw: "summary_generation_failed", expected: "摘要生成失败" },
      { raw: "invalid_summary_output:bad_json", expected: "返回格式不符合要求" },
      { raw: "unexpected_snake_case_error", expected: "摘要生成失败" },
    ] as const;

    for (const { raw, expected } of errorCases) {
      vi.mocked(v38ApiClient.generatePassageSummary).mockResolvedValueOnce(
        makeSummary({
          passage_id: `p-err-${raw}`,
          document_id: "doc-err",
          status: "failed",
          l0: null,
          l1_facts: [],
          citations: [],
          error_message: raw,
          retryable: !raw.startsWith("pii_"),
        }),
      );
      const user = userEvent.setup();
      render(<PassageSummaryCollapse passageId={`p-err-${raw}`} onOpenDocument={vi.fn()} />);

      await user.click(screen.getByTestId(`passage-summary-trigger-p-err-${raw}`));
      const alert = await screen.findByTestId(`passage-summary-failed-p-err-${raw}`);
      const text = alert.textContent ?? "";
      expect(text).toContain(expected);
      const retry = screen.queryByTestId(`passage-summary-retry-failed-p-err-${raw}`);
      expect(Boolean(retry)).toBe(!raw.startsWith("pii_"));
      expect(text).not.toMatch(/[a-z]+_[a-z_]+|[A-Z]{2,}_[A-Z_]+/);
      expect(text).not.toContain("后台摘要队列");
      expect(text).not.toContain("摘要许可");

      cleanup();
      vi.clearAllMocks();
    }
  });

  it("re-expands after collapse by hiding stale data, entering loading, and revalidating with force: false", async () => {
    const firstSummary = makeSummary({
      passage_id: "p-reopen",
      l0: "首次生成 L0 旧摘要",
      l1_facts: ["首次要点"],
    });
    const revalidatedDeferred = deferred<ContextLayerSummary>();

    vi.mocked(v38ApiClient.generatePassageSummary)
      .mockResolvedValueOnce(firstSummary)
      .mockReturnValueOnce(revalidatedDeferred.promise);

    const user = userEvent.setup();
    render(<PassageSummaryCollapse passageId="p-reopen" onOpenDocument={vi.fn()} />);

    const trigger = screen.getByTestId("passage-summary-trigger-p-reopen");

    // 1. 首次展开生成并展示
    await user.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-reopen")).toBeTruthy();
    });
    expect(screen.getByText("首次生成 L0 旧摘要")).toBeTruthy();
    expect(v38ApiClient.generatePassageSummary).toHaveBeenCalledTimes(1);
    expect(v38ApiClient.generatePassageSummary).toHaveBeenLastCalledWith(
      "p-reopen",
      { detail_level: "l1", force: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // 2. 收起
    await user.click(trigger);

    // 3. 再次展开：必须立即隐藏未校验旧内容并进入 loading，同时重新发起 force: false 核验
    await user.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-generating-p-reopen")).toBeTruthy();
    });
    expect(screen.queryByTestId("passage-summary-ready-p-reopen")).toBeNull();
    expect(screen.queryByText("首次生成 L0 旧摘要")).toBeNull();
    expect(v38ApiClient.generatePassageSummary).toHaveBeenCalledTimes(2);
    expect(v38ApiClient.generatePassageSummary).toHaveBeenLastCalledWith(
      "p-reopen",
      { detail_level: "l1", force: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // 4. 收到新结果后更新展示
    await act(async () => {
      revalidatedDeferred.resolve(
        makeSummary({
          passage_id: "p-reopen",
          l0: "核验后更新的 L0 摘要",
          l1_facts: ["核验后新要点"],
        }),
      );
      await revalidatedDeferred.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-reopen")).toBeTruthy();
    });
    expect(screen.getByText("核验后更新的 L0 摘要")).toBeTruthy();
    expect(screen.queryByText("首次生成 L0 旧摘要")).toBeNull();
  });

  it("aborts in-flight generation when collapsed before completion", async () => {
    const slow = deferred<ContextLayerSummary>();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(v38ApiClient.generatePassageSummary).mockImplementation((_id, _payload, opts) => {
      capturedSignal = opts?.signal;
      return slow.promise;
    });

    const user = userEvent.setup();
    render(<PassageSummaryCollapse passageId="p-abort-collapse" onOpenDocument={vi.fn()} />);

    const trigger = screen.getByTestId("passage-summary-trigger-p-abort-collapse");
    await user.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-generating-p-abort-collapse")).toBeTruthy();
    });
    expect(capturedSignal?.aborted).toBe(false);

    await user.click(trigger);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("syncs AI summary status dot across left card and right preview panel instances (#314)", async () => {
    vi.mocked(v38ApiClient.generatePassageSummary).mockResolvedValueOnce(
      makeSummary({ passage_id: "p-sync-dot", status: "ready", l0: "同步后的摘要" }),
    );
    const user = userEvent.setup();
    const { rerender } = render(
      <div>
        <div data-testid="left-host">
          <PassageSummaryCollapse passageId="p-sync-dot" onOpenDocument={vi.fn()} />
        </div>
      </div>,
    );

    const leftTrigger = screen.getByTestId("passage-summary-trigger-p-sync-dot");
    const leftDotBefore = screen.getByTestId("passage-summary-dot-p-sync-dot").style
      .backgroundColor;
    await user.click(leftTrigger);
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-sync-dot")).toBeTruthy();
    });
    const leftDotReady = screen.getByTestId("passage-summary-dot-p-sync-dot").style.backgroundColor;
    expect(leftDotReady).not.toBe(leftDotBefore);

    // 选中原段后右侧预览栏新挂载同 passageId 的摘要组件：圆点必须同步为已就绪颜色
    rerender(
      <div>
        <div data-testid="left-host">
          <PassageSummaryCollapse passageId="p-sync-dot" onOpenDocument={vi.fn()} />
        </div>
        <div data-testid="right-host">
          <PassageSummaryCollapse passageId="p-sync-dot" onOpenDocument={vi.fn()} />
        </div>
      </div>,
    );
    const dots = screen.getAllByTestId("passage-summary-dot-p-sync-dot");
    expect(dots).toHaveLength(2);
    expect(dots[1]?.style.backgroundColor).toBe(leftDotReady);
  });

  it("restores shared summary dot when an in-flight request is aborted on unmount or collapse during regenerate (#314)", async () => {
    const slowFirst = deferred<ContextLayerSummary>();
    const slowRegen = deferred<ContextLayerSummary>();
    vi.mocked(v38ApiClient.generatePassageSummary)
      .mockReturnValueOnce(slowFirst.promise)
      .mockResolvedValueOnce(
        makeSummary({ passage_id: "p-abort-regen", status: "ready", l0: "已就绪摘要" }),
      )
      .mockReturnValueOnce(slowRegen.promise);

    const user = userEvent.setup();
    const { rerender } = render(
      <div>
        <div data-testid="left-host">
          <PassageSummaryCollapse passageId="p-abort-unmount" onOpenDocument={vi.fn()} />
        </div>
        <div data-testid="right-host">
          <PassageSummaryCollapse passageId="p-abort-unmount" onOpenDocument={vi.fn()} />
        </div>
      </div>,
    );

    const initialColor = screen.getAllByTestId("passage-summary-dot-p-abort-unmount")[0]!.style
      .backgroundColor;
    // 右栏发起首次生成，两栏圆点变为生成中；卸载右栏后左栏必须恢复初始灰点而非滞留琥珀色
    await user.click(screen.getAllByTestId("passage-summary-trigger-p-abort-unmount")[1]!);
    await waitFor(() => {
      expect(
        screen.getAllByTestId("passage-summary-dot-p-abort-unmount")[0]!.style.backgroundColor,
      ).not.toBe(initialColor);
    });
    rerender(
      <div>
        <div data-testid="left-host">
          <PassageSummaryCollapse passageId="p-abort-unmount" onOpenDocument={vi.fn()} />
        </div>
      </div>,
    );
    expect(screen.getByTestId("passage-summary-dot-p-abort-unmount").style.backgroundColor).toBe(
      initialColor,
    );

    // 已就绪状态下点「重新生成」，中途收起必须恢复为 ready 绿点而非滞留琥珀色
    rerender(<PassageSummaryCollapse passageId="p-abort-regen" onOpenDocument={vi.fn()} />);
    const regenTrigger = screen.getByTestId("passage-summary-trigger-p-abort-regen");
    await user.click(regenTrigger);
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-abort-regen")).toBeTruthy();
    });
    const readyColor = screen.getByTestId("passage-summary-dot-p-abort-regen").style
      .backgroundColor;
    await user.click(screen.getByTestId("passage-summary-regenerate-p-abort-regen"));
    await waitFor(() => {
      expect(
        screen.getByTestId("passage-summary-dot-p-abort-regen").style.backgroundColor,
      ).not.toBe(readyColor);
    });
    await user.click(regenTrigger);
    expect(screen.getByTestId("passage-summary-dot-p-abort-regen").style.backgroundColor).toBe(
      readyColor,
    );
  });
});
