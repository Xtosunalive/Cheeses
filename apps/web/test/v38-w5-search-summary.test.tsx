// @vitest-environment happy-dom
import { PassageSummaryCollapse } from "@/features/search/PassageSummaryCollapse";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
import { SearchWorkbenchView } from "@/features/search/SearchWorkbenchView";
import { useSearchWorkbench } from "@/features/search/useSearchWorkbench";
import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import { v38ApiClient } from "@/lib/api-client-v38";
import { ToastApiBinding } from "@/lib/toast";
import type {
  ContextLayerSummary,
  PassageRecord,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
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
    getDocumentEvidencePack: vi.fn(async () => ({
      pack: {
        library_id: "lib",
        generated_at: "2026-01-01T00:00:00.000Z",
        history_started_at: null,
        groups: [],
        events: [],
      },
    })),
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
      getPassageSummary: vi.fn(),
      retrySummaryQueue: vi.fn(async () => ({
        accepted: true,
        job_id: "job-1",
        state: "running",
        reason: null,
      })),
    },
  };
});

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
    l1_gaps: [
      {
        kind: "needs_review",
        summary: "后续《再查》单独更新了早班卡纸排查结论。",
        citations: [
          {
            document_id: "doc-2",
            relative_path: "notes/recheck.md",
            start_line: 9,
            end_line: 12,
            passage_hash: "hash-2",
          },
        ],
      },
    ],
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

describe("v3.8 W5 搜索路由标识、向量降级提示与 L0/L1 折叠摘要", () => {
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

    const ftsBadge = screen.getByTestId("passage-recall-source-p-fts");
    expect(ftsBadge.textContent).toBe("精准匹配");
    const semBadge = screen.getByTestId("passage-recall-source-p-sem");
    expect(semBadge.textContent).toBe("语义补全");
    expect(screen.queryByTestId("passage-recall-source-p-plain")).toBeNull();
    expect(v38ApiClient.getPassageSummary).not.toHaveBeenCalled();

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

  it("loads summary lazily on expand, stops card selection bubbling, and renders ready L0/L1/gaps/citations", async () => {
    const qc = createInteractiveQueryClient();
    const onSelect = vi.fn();
    const onOpenDocument = vi.fn();
    const passage = makePassage({ passage_id: "p-ready", recall_source: "semantic" });
    vi.mocked(v38ApiClient.getPassageSummary).mockResolvedValueOnce(
      makeSummary({ passage_id: "p-ready" }),
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <SearchPassageCard passage={passage} onSelect={onSelect} onOpenDocument={onOpenDocument} />
      </QueryClientProvider>,
    );

    expect(v38ApiClient.getPassageSummary).not.toHaveBeenCalled();
    expect(screen.queryByTestId("passage-summary-ready-p-ready")).toBeNull();

    await user.click(screen.getByTestId("passage-summary-trigger-p-ready"));

    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-ready")).toBeTruthy();
    });
    expect(v38ApiClient.getPassageSummary).toHaveBeenCalledTimes(1);
    expect(v38ApiClient.getPassageSummary).toHaveBeenCalledWith("p-ready", "l1");
    expect(onSelect).not.toHaveBeenCalled();

    expect(screen.getByText("P18 重复出票根因为任务重发，关闭重发后十次复验通过。")).toBeTruthy();
    expect(screen.getByText("早晚班均复现 P18 重复出票")).toBeTruthy();
    expect(screen.getByText("后续《再查》单独更新了早班卡纸排查结论。")).toBeTruthy();

    const mainCite0 = screen.getByTestId("passage-summary-cite-p-ready-0");
    expect(mainCite0.textContent).toBe("L14–L18");
    const mainCite1 = screen.getByTestId("passage-summary-cite-p-ready-1");
    expect(mainCite1.textContent).toBe("L20");
    const gapCite = screen.getByTestId("passage-summary-gap-cite-p-ready-0-0");
    expect(gapCite.textContent).toBe("L9–L12");

    await user.click(gapCite);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-2", 9);
    await user.click(mainCite0);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-1", 14);
  });

  it("renders loading and network error states with retry refetch", async () => {
    const qc = createInteractiveQueryClient();
    let resolvePending: ((val: ContextLayerSummary) => void) | undefined;
    vi.mocked(v38ApiClient.getPassageSummary)
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <PassageSummaryCollapse passageId="p-err" onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("passage-summary-trigger-p-err"));
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-error-p-err")).toBeTruthy();
    });

    await user.click(screen.getByTestId("passage-summary-retry-query-p-err"));
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-loading-p-err")).toBeTruthy();
    });
    expect(screen.getByText("正在加载摘要，不影响查看原文")).toBeTruthy();

    await act(async () => {
      resolvePending?.(makeSummary({ passage_id: "p-err", status: "ready" }));
    });
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-ready-p-err")).toBeTruthy();
    });
  });

  it("renders not_generated, generating, failed (with retry), no_match, and unauthorized states", async () => {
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
        text: "暂无匹配摘要",
      },
      {
        id: "p-unauth",
        status: "unauthorized",
        testId: "passage-summary-unauthorized-p-unauth",
        text: "未开启自动摘要或无权限查看",
      },
    ];

    for (const item of simpleCases) {
      const qc = createInteractiveQueryClient();
      vi.mocked(v38ApiClient.getPassageSummary).mockResolvedValueOnce(
        makeSummary({
          passage_id: item.id,
          status: item.status,
          l0: null,
          l1_facts: [],
          l1_gaps: [],
          citations: [],
        }),
      );
      render(
        <QueryClientProvider client={qc}>
          <PassageSummaryCollapse passageId={item.id} onOpenDocument={vi.fn()} />
        </QueryClientProvider>,
      );
      await user.click(screen.getByTestId(`passage-summary-trigger-${item.id}`));
      const el = await screen.findByTestId(item.testId);
      expect(el.textContent).toContain(item.text);
      cleanup();
    }

    const qcFail = createInteractiveQueryClient();
    vi.mocked(v38ApiClient.getPassageSummary)
      .mockResolvedValueOnce(
        makeSummary({
          passage_id: "p-fail",
          document_id: "doc-fail",
          status: "failed",
          l0: null,
          l1_facts: [],
          l1_gaps: [],
          citations: [],
          error_message: "上游模型超时",
        }),
      )
      .mockResolvedValueOnce(makeSummary({ passage_id: "p-fail", status: "generating" }));

    render(
      <QueryClientProvider client={qcFail}>
        <PassageSummaryCollapse passageId="p-fail" onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("passage-summary-trigger-p-fail"));
    const failAlert = await screen.findByTestId("passage-summary-failed-p-fail");
    expect(failAlert.textContent).toContain("上游模型超时");

    await user.click(screen.getByTestId("passage-summary-retry-failed-p-fail"));
    await waitFor(() => {
      expect(v38ApiClient.retrySummaryQueue).toHaveBeenCalledWith({
        document_ids: ["doc-fail"],
        force_retry_failed: true,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("passage-summary-generating-p-fail")).toBeTruthy();
    });
    expect(apiClient.getDocumentDetail).not.toHaveBeenCalled();
  });

  it("resets summary collapse state when switching passages in SearchPassagePreviewPanel", async () => {
    const qc = createInteractiveQueryClient();
    const passageA = makePassage({ passage_id: "p-A", document_id: "doc-A" });
    const passageB = makePassage({ passage_id: "p-B", document_id: "doc-B" });

    vi.mocked(v38ApiClient.getPassageSummary).mockResolvedValueOnce(
      makeSummary({ passage_id: "p-A", l0: "原段 A 专属摘要" }),
    );

    const user = userEvent.setup();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel passage={passageA} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("passage-summary-trigger-p-A"));
    await waitFor(() => {
      expect(screen.getByText("原段 A 专属摘要")).toBeTruthy();
    });

    rerender(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel passage={passageB} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.queryByText("原段 A 专属摘要")).toBeNull();
    expect(screen.getByTestId("passage-summary-trigger-p-B")).toBeTruthy();
    expect(screen.queryByTestId("passage-summary-ready-p-B")).toBeNull();
    expect(v38ApiClient.getPassageSummary).toHaveBeenCalledTimes(1);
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

  it("shows plain Chinese toast without raw snake_case codes when PassageSummaryCollapse retry is rejected", async () => {
    const cases = [
      { reason: "no_candidates", expected: "当前没有需要更新或重试的摘要" },
      { reason: "already_running", expected: "已有摘要更新任务正在运行" },
    ] as const;

    for (const { reason, expected } of cases) {
      const qc = createInteractiveQueryClient();
      vi.mocked(v38ApiClient.getPassageSummary).mockResolvedValueOnce(
        makeSummary({
          passage_id: `p-rej-${reason}`,
          document_id: "doc-rej",
          status: "failed",
          l0: null,
          l1_facts: [],
          l1_gaps: [],
          citations: [],
          error_message: "生成超时",
        }),
      );
      vi.mocked(v38ApiClient.retrySummaryQueue).mockResolvedValueOnce({
        accepted: false,
        job_id: null,
        state: "idle",
        reason,
      });

      const user = userEvent.setup();
      render(
        <AntApp>
          <ToastApiBinding />
          <QueryClientProvider client={qc}>
            <PassageSummaryCollapse passageId={`p-rej-${reason}`} onOpenDocument={vi.fn()} />
          </QueryClientProvider>
        </AntApp>,
      );

      await user.click(screen.getByTestId(`passage-summary-trigger-p-rej-${reason}`));
      await screen.findByTestId(`passage-summary-failed-p-rej-${reason}`);
      await user.click(screen.getByTestId(`passage-summary-retry-failed-p-rej-${reason}`));

      const toastNode = await screen.findByTestId("app-toast");
      expect(toastNode.textContent).toContain(expected);
      expect(toastNode.textContent).not.toContain("no_candidates");
      expect(toastNode.textContent).not.toContain("already_running");
      expect(v38ApiClient.getPassageSummary).toHaveBeenCalledTimes(1);

      cleanup();
      vi.clearAllMocks();
    }
  });

  it("localizes raw backend summary error codes like AI_ENDPOINT_ERROR (502) and pii_blocked into Chinese", async () => {
    const errorCases = [
      { raw: "AI_ENDPOINT_ERROR (502)", expected: "摘要模型接口返回错误" },
      { raw: "pii_blocked", expected: "命中隐私保护规则" },
      { raw: "invalid_summary_output:bad_json", expected: "返回格式不符合要求" },
    ] as const;

    for (const { raw, expected } of errorCases) {
      const qc = createInteractiveQueryClient();
      vi.mocked(v38ApiClient.getPassageSummary).mockResolvedValueOnce(
        makeSummary({
          passage_id: `p-err-${raw}`,
          document_id: "doc-err",
          status: "failed",
          l0: null,
          l1_facts: [],
          l1_gaps: [],
          citations: [],
          error_message: raw,
        }),
      );
      const user = userEvent.setup();
      render(
        <QueryClientProvider client={qc}>
          <PassageSummaryCollapse passageId={`p-err-${raw}`} onOpenDocument={vi.fn()} />
        </QueryClientProvider>,
      );

      await user.click(screen.getByTestId(`passage-summary-trigger-p-err-${raw}`));
      const alert = await screen.findByTestId(`passage-summary-failed-p-err-${raw}`);
      expect(alert.textContent).toContain(expected);
      expect(alert.textContent).not.toContain("AI_ENDPOINT_ERROR");
      expect(alert.textContent).not.toContain("pii_blocked");
      expect(alert.textContent).not.toContain("invalid_summary_output");

      cleanup();
      vi.clearAllMocks();
    }
  });
});
