// @vitest-environment happy-dom
import { SearchConceptCard } from "@/features/search/SearchConceptCard";
import { SearchConceptPreviewPanel } from "@/features/search/SearchConceptPreviewPanel";
import { SearchDocumentHit } from "@/features/search/SearchDocumentHit";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
import { SearchWorkbenchView } from "@/features/search/SearchWorkbenchView";
import { DocumentsInboxOverview } from "@/features/sources/DocumentsInboxOverview";
import { ProblemFilesView } from "@/features/sources/ProblemFilesView";
import { buildAppTheme } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import { rememberRecentDoc } from "@/lib/recent-docs";
import { ToastApiBinding } from "@/lib/toast";
import type { DocumentListItem, PassageRecord, ProblemFileItem } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider, theme as antdTheme } from "antd";
import type { ReactNode } from "react";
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
    acknowledgeDocument: vi.fn(async () => ({ ok: true })),
    getDocumentDetail: vi.fn(),
    search: vi.fn(async () => ({ concepts: [], documents: [] })),
    listDomains: vi.fn(async () => ({ domains: [] })),
    listConceptTypes: vi.fn(async () => ({ items: [] })),
    getConceptDetail: vi.fn(async () => null),
  },
}));

vi.mock("@/lib/api-client-passages", () => ({
  passagesApiClient: {
    listProblemFiles: vi.fn(),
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

function renderMono(node: ReactNode, isDark = false) {
  const qc = createInteractiveQueryClient();
  return render(
    <ConfigProvider theme={buildAppTheme(isDark)}>
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={qc}>{node}</QueryClientProvider>
      </AntApp>
    </ConfigProvider>,
  );
}

function makeDoc(overrides: Partial<DocumentListItem> = {}): DocumentListItem {
  return {
    id: "doc-1",
    source_root: "vault",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    relative_path: "notes/kafka.md",
    title: "Kafka 实践笔记",
    content_hash: "sha256:aaa",
    acknowledged_hash: "sha256:aaa",
    status: "synced",
    ingested_at: "2026-12-20T10:00:00Z",
    acknowledged_at: "2026-12-20T10:00:00Z",
    concepts_count: 2,
    pending_count: 0,
    ...overrides,
  };
}

describe("v3.13 W4 (#253): 数据源总览/问题文件与搜索工作台 Cheeses Mono 收敛", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("DocumentsInboxOverview renders 3 metrics, compact AntD Table for single-doc sync, and recent cards without batch confirm or trend chart", async () => {
    const driftedDoc = makeDoc({
      id: "doc-drift",
      relative_path: "notes/kafka.md",
      title: "Kafka 实践笔记",
      status: "drifted",
      concepts_count: 1,
    });
    const unextractedDoc = makeDoc({
      id: "doc-unextracted",
      relative_path: "notes/raw.md",
      title: "原始草稿",
      status: "synced",
      concepts_count: 0,
    });
    rememberRecentDoc("doc-unextracted");

    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue({
      document: { id: "doc-unextracted", relative_path: "notes/raw.md" },
      content_markdown: "# 原始草稿\n\n第一段正文摘要。\n\n第二段。",
      wikilinks: [],
      mentioned_concepts: [{ kind: "certified", id: "c-1", name: "消息队列", locator: "L3" }],
      source_tags: [],
      resolved_domains: [],
      ai_policy_decision: { allowed: true },
    } as never);

    const onSelectDocument = vi.fn();
    const user = userEvent.setup();
    const { container } = renderMono(
      <DocumentsInboxOverview
        items={[driftedDoc, unextractedDoc]}
        total={12}
        isLoading={false}
        onSelectDocument={onSelectDocument}
      />,
    );

    expect(screen.getByTestId("documents-inbox")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("已索引文档")).toBeTruthy();
    expect(screen.getByText("待处理变动")).toBeTruthy();
    expect(screen.getByText("未提炼概念文档")).toBeTruthy();

    // 紧凑 AntD Table 承载待核对单篇队列，保留原有 data-testid 与文案，且采用固定列宽布局
    const inboxTable = container.querySelector(".ant-table table") as HTMLTableElement | null;
    expect(inboxTable).toBeTruthy();
    expect(inboxTable?.style.tableLayout).toBe("fixed");
    const row = screen.getByTestId("inbox-row");
    expect(row.getAttribute("data-doc-path")).toBe("notes/kafka.md");
    expect(row.textContent).toContain("原文有改动，待重新同步");

    // 明确不做批量同步确认
    expect(screen.queryByText(/批量/)).toBeNull();

    // 单篇核对按钮点击或按 Enter 仅触发单篇同步，不误触发行打开
    const syncBtn = screen.getByTestId("inbox-action-drifted-doc-drift");
    await user.click(syncBtn);
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledWith("doc-drift");
    expect(onSelectDocument).not.toHaveBeenCalled();

    vi.mocked(apiClient.acknowledgeDocument).mockClear();
    syncBtn.focus();
    await user.keyboard("{Enter}");
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledWith("doc-drift");
    expect(onSelectDocument).not.toHaveBeenCalled();

    // 点击行打开详情
    await user.click(row);
    expect(onSelectDocument).toHaveBeenCalledWith("doc-drift");

    // 最近阅读卡保留
    expect(await screen.findByTestId("recent-doc-card")).toBeTruthy();
  });

  it("ProblemFilesView preserves honest 4 states and renders compact AntD Table with real-time PII line jumps", async () => {
    const onOpenDocumentLine = vi.fn();
    const user = userEvent.setup();

    // 1. 错误态 + 就近重试 → 2. 空态
    vi.mocked(passagesApiClient.listProblemFiles)
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({ items: [], total: 0 });

    renderMono(<ProblemFilesView onOpenDocumentLine={onOpenDocumentLine} />);
    await waitFor(() => {
      expect(screen.getByTestId("query-error-state-retry")).toBeTruthy();
    });
    await user.click(screen.getByTestId("query-error-state-retry"));
    await waitFor(() => {
      expect(screen.getByText("当前知识库暂无问题文件")).toBeTruthy();
    });
    cleanup();

    // 3. 有数据态：紧凑 AntD Table + 实时行号定位 + 零彩底 Tag
    const piiItem: ProblemFileItem = {
      document_id: "doc-pii",
      relative_path: "notes/pii-sample.md",
      title: "敏感样例",
      issues: ["pii"],
      readable: true,
      ingest_error: null,
      pii_hits: [
        { line: 4, preview: "138****0000" },
        { line: 9, preview: "a***@example.com" },
      ],
      external_exposure_status: "not_exposed",
      exposed_domains: [],
      target_action: "document",
    };
    vi.mocked(passagesApiClient.listProblemFiles).mockResolvedValueOnce({
      items: [piiItem],
      total: 1,
    });

    const { container } = renderMono(<ProblemFilesView onOpenDocumentLine={onOpenDocumentLine} />);
    const row = await screen.findByTestId("problem-file-row-doc-pii");
    expect(row).toBeTruthy();
    const problemTable = container.querySelector(".ant-table table") as HTMLTableElement | null;
    expect(problemTable).toBeTruthy();
    expect(problemTable?.style.tableLayout).toBe("fixed");
    expect(container.querySelector(".ant-tag")).toBeNull();

    await user.click(screen.getByTestId("problem-file-pii-line-doc-pii-4"));
    expect(onOpenDocumentLine).toHaveBeenCalledWith("doc-pii", 4);

    await user.click(screen.getByTestId("problem-file-jump-doc-pii"));
    expect(onOpenDocumentLine).toHaveBeenCalledWith("doc-pii", 4);
  });

  it("SearchWorkbenchView pairs scope Segmented and tutorial Switch to prevent orphan wrap at narrow viewports", () => {
    renderMono(
      <SearchWorkbenchView initialQuery="" onOpenConcept={vi.fn()} onOpenDocument={vi.fn()} />,
    );
    const controls = screen.getByTestId("search-workbench-controls");
    expect(controls.className).toContain("shrink-0");
    expect(controls.querySelector('[data-testid="search-scope-segmented"]')).toBeTruthy();
    expect(controls.querySelector('[data-testid="search-tutorial-switch"]')).toBeTruthy();
  });

  it("Search cards and preview panels apply Mono neutral selected border/fill without colored tags", async () => {
    const token = antdTheme.getDesignToken(buildAppTheme(false));
    const passage = {
      passage_id: "p-mono",
      document_id: "doc-1",
      relative_path: "notes/mono.md",
      document_title: "Mono 样式测试",
      passage_kind: "prose",
      start_line: 12,
      end_line: 14,
      content: "选中卡片使用柔和中性边框与极浅中性底色。",
      block_id: null,
      event_date: "2026-12-20",
      match_mode: "same_passage",
      recall_source: "semantic",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
      followup_count: 0,
    } as unknown as PassageRecord;

    vi.mocked(apiClient.getDocumentDetail).mockResolvedValueOnce({
      document: { id: "doc-1", relative_path: "notes/mono.md" },
      content_markdown: "# Mono 样式测试\n\n正文",
      wikilinks: [],
      mentioned_concepts: [
        { kind: "pending", pending_key: "pk-1", name: "待补全概念", locator: "L1" },
      ],
      source_tags: ["Mono"],
      resolved_domains: [],
      ai_policy_decision: { allowed: true },
    } as never);

    const { container } = renderMono(
      <div>
        <SearchDocumentHit
          hit={{
            id: "doc-1",
            source_root: "vault",
            relative_path: "notes/mono.md",
            title: "Mono 样式测试",
            snippet: "命中摘要",
            locator: "L12",
          }}
          onOpenDocument={vi.fn()}
        />
        <SearchPassageCard passage={passage} selected onOpenDocument={vi.fn()} />
        <SearchConceptCard
          concept={{
            id: "c-1",
            name: "核心概念",
            domainName: "架构域",
            summary: "概念摘要",
            aliases: [],
            hasPii: false,
            children: [{ id: "c-2", name: "子概念", relationLabel: "依赖", summary: "出向关联" }],
          }}
          selected
          expanded
          onSelect={vi.fn()}
          onToggleExpand={vi.fn()}
          onOpenConcept={vi.fn()}
        />
        <SearchPassagePreviewPanel passage={passage} onOpenDocument={vi.fn()} onClose={vi.fn()} />
        <SearchConceptPreviewPanel
          concept={{
            id: "c-1",
            name: "核心概念",
            domainName: "架构域",
            summary: "概念摘要",
            aliases: [],
            hasPii: false,
            children: [],
          }}
          detail={null}
          onOpenConcept={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );

    const norm = (value: string) => value.replace(/\s+/g, "");
    const passageCard = screen.getByTestId("search-passage-card-p-mono") as HTMLElement;
    const conceptCard = screen.getByTestId("search-concept-card-c-1") as HTMLElement;
    expect(norm(passageCard.style.background)).toBe(norm(token.colorFillQuaternary));
    expect(norm(passageCard.style.borderColor)).toBe(norm(token.colorBorder));
    expect(norm(conceptCard.style.background)).toBe(norm(token.colorFillQuaternary));
    expect(norm(conceptCard.style.borderColor)).toBe(norm(token.colorBorder));

    await waitFor(() => {
      expect(screen.getByTestId("passage-preview-source-tags")).toBeTruthy();
      expect(screen.getByText("待确认")).toBeTruthy();
    });
    expect(container.querySelector(".ant-tag")).toBeNull();
  });
});
