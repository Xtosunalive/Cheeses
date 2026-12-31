// @vitest-environment happy-dom
import { SearchConceptPreviewPanel } from "@/features/search/SearchConceptPreviewPanel";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassageFollowups } from "@/features/search/SearchPassageFollowups";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
import { SearchWorkbenchView } from "@/features/search/SearchWorkbenchView";
import {
  hitToConceptDisplayNode,
  isPassageContentCollapsible,
} from "@/features/search/search-workbench-helpers";
import { DocumentAuthorSection } from "@/features/sources/DocumentAuthorSection";
import { ProblemFilesView } from "@/features/sources/ProblemFilesView";
import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import type { PassageRecord, ProblemFileItem } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

describe("v3.6 passages UI helpers and components", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("resolves concept domain UUID to display name instead of showing raw UUID", () => {
    const node = hitToConceptDisplayNode(
      {
        id: "c-1",
        name: "缓存雪崩",
        aliases: [],
        certification: "certified",
        summary: "摘要",
        snippet: "摘要",
        match_field: "name",
        note_path: "notes/cache.md",
      },
      {
        concept: {
          id: "c-1",
          name: "缓存雪崩",
          aliases: [],
          certification: "certified",
          summary: "摘要",
          key_points: [],
          tags: [],
          properties: {},
          domain_ids: ["d0000001-0000-4000-8000-000000000001"],
          evidence: [],
        },
        relations: [],
        pii_tagged: false,
      } as never,
      new Map([["d0000001-0000-4000-8000-000000000001", "系统稳定性"]]),
    );
    expect(node.domainName).toBe("系统稳定性");
  });

  it("SearchPassageCard expands common-clue related records without manual mark buttons (D22)", async () => {
    const passage = {
      passage_id: "p-1",
      document_id: "doc-1",
      relative_path: "notes/old.md",
      document_title: "旧排查",
      passage_kind: "prose",
      start_line: 4,
      end_line: 5,
      content: "测试原段正文 R72。",
      block_id: null,
      event_date: null,
      match_mode: "scattered",
      pii_tagged: false,
      followup_count: 1,
    } as unknown as PassageRecord;
    const candPassage = {
      ...passage,
      passage_id: "p-2",
      document_id: "doc-2",
      relative_path: "notes/fix.md",
      document_title: "复查补记",
      event_date: "2026-06-10",
      content: "R72 复查：已更正。",
    } as unknown as PassageRecord;
    vi.mocked(passagesApiClient.getPassageFollowups).mockResolvedValue({
      passage_id: "p-1",
      total: 1,
      items: [
        {
          passage: candPassage,
          matched_anchors: [{ kind: "code", value: "r72" }],
        },
      ],
    });

    const user = userEvent.setup();
    render(<SearchPassageCard passage={passage} onOpenDocument={vi.fn()} />);
    expect(screen.getByText("分散")).toBeTruthy();
    expect(screen.getByText("日期未知")).toBeTruthy();
    expect(screen.getByText("相关记录 1")).toBeTruthy();

    await user.click(screen.getByTestId("passage-toggle-followups-p-1"));
    await waitFor(() => {
      expect(screen.getByTestId("followup-candidate-p-2")).toBeTruthy();
    });
    expect(screen.getByText("2026-06-10")).toBeTruthy();
    expect(screen.queryByTestId("followup-mark-corrects-p-2")).toBeNull();
  });

  it("SearchPassageFollowups renders loading, empty, and error states", () => {
    const base = { passage_id: "p-1" } as unknown as PassageRecord;
    const { rerender } = render(
      <SearchPassageFollowups
        basePassage={base}
        loading
        error={null}
        items={[]}
        onRetry={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-followups-loading")).toBeTruthy();

    rerender(
      <SearchPassageFollowups
        basePassage={base}
        loading={false}
        error={new Error("boom")}
        items={[]}
        onRetry={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-followups-error")).toBeTruthy();

    rerender(
      <SearchPassageFollowups
        basePassage={base}
        loading={false}
        error={null}
        items={[]}
        onRetry={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-followups-empty")).toBeTruthy();
  });

  it("DocumentAuthorSection renders nothing in local single-user mode", () => {
    const qc = createInteractiveQueryClient();
    const { container } = render(
      <QueryClientProvider client={qc}>
        <DocumentAuthorSection documentId="doc-1" authorUserId={null} />
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe("");
  });

  it("SearchConceptPreviewPanel renders concept type and updated_at when present", () => {
    render(
      <SearchConceptPreviewPanel
        concept={{
          id: "c-1",
          name: "缓存雪崩",
          domainName: "系统稳定性",
          summary: "摘要",
          aliases: ["Cache Avalanche"],
          hasPii: false,
          children: [],
        }}
        detail={
          {
            concept: {
              id: "c-1",
              name: "缓存雪崩",
              aliases: ["Cache Avalanche"],
              type: "pattern",
              summary: "摘要",
              key_points: [],
              properties: {},
              domain_ids: ["d-1"],
            },
            updated_at: "2026-12-15T10:00:00Z",
            evidence: [],
            relations: [],
            pii_tagged: false,
          } as never
        }
        conceptTypeLabelByKey={new Map([["pattern", "架构模式"]])}
        onOpenConcept={vi.fn()}
      />,
    );
    expect(screen.getByText("概念类型")).toBeTruthy();
    expect(screen.getByText("架构模式")).toBeTruthy();
    expect(screen.getByText("最近更新")).toBeTruthy();
    expect(screen.getByText("2026-12-15")).toBeTruthy();
  });

  it("SearchPassagePreviewPanel reuses read-only document sidebar sections without duplicating context or followups", async () => {
    const passage = {
      passage_id: "p-1",
      document_id: "doc-1",
      relative_path: "notes/redis-old.md",
      document_title: "结算服务 Redis 升级排查",
      passage_kind: "prose",
      start_line: 8,
      end_line: 8,
      content: "升级后 Redis 内存升高，编号 R72。",
      block_id: null,
      event_date: "2026-04-12",
      match_mode: "same_passage",
      anchors: { tags: [], codes: ["r72"], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
    } as unknown as PassageRecord;

    vi.mocked(apiClient.getDocumentDetail).mockResolvedValueOnce({
      document: { id: "doc-1", relative_path: "notes/redis-old.md" },
      content_markdown: "---\nowner: ops\ntags:\n  - redis\n---\n# 结算服务 Redis 升级排查\n\n正文",
      wikilinks: [],
      mentioned_concepts: [
        {
          kind: "certified",
          id: "c-redis",
          name: "Redis 内存治理",
          locator: "L8",
          excerpt: "Redis",
        },
        {
          kind: "pending",
          pending_key: "pk-r72",
          name: "缓存碎片",
          locator: "L8",
          excerpt: "碎片",
        },
      ],
      source_tags: ["redis"],
      resolved_domains: [
        {
          id: "dom-1",
          name: "基础架构",
          reasons: [{ kind: "source_tag", detail: "#redis" }],
        },
      ],
      ai_policy_decision: { allowed: true },
    } as never);

    const onOpenConcept = vi.fn();
    const onOpenZone = vi.fn();
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel
          passage={passage}
          libraryName="demo-vault"
          onOpenDocument={vi.fn()}
          onOpenConcept={onOpenConcept}
          onOpenZone={onOpenZone}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("passage-preview-panel")).toBeTruthy();
    expect(screen.getByText("结算服务 Redis 升级排查")).toBeTruthy();
    expect(screen.getByText("2026-04-12")).toBeTruthy();
    expect(screen.getByText("r72")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("document-frontmatter-section")).toBeTruthy();
      expect(screen.getByText("ops")).toBeTruthy();
      expect(screen.getByTestId("document-resolved-domains")).toBeTruthy();
      expect(screen.getByText("基础架构")).toBeTruthy();
      expect(screen.getByTestId("passage-preview-source-tags")).toBeTruthy();
      expect(screen.getByTestId("passage-preview-mentioned-concepts")).toBeTruthy();
      expect(screen.getByText("Redis 内存治理")).toBeTruthy();
      expect(screen.getByText("缓存碎片")).toBeTruthy();
    });
    // 搜索右栏保持只读且不重复展开上下文/相关记录
    expect(screen.queryByTestId("btn-mount-document-domain")).toBeNull();
    expect(screen.queryByTestId("passage-preview-more-context")).toBeNull();
    expect(screen.queryByTestId("passage-followups-empty")).toBeNull();

    await user.click(screen.getByText("Redis 内存治理"));
    expect(onOpenConcept).toHaveBeenCalledWith("c-redis");
    await user.click(screen.getByText("基础架构"));
    expect(onOpenZone).toHaveBeenCalledWith("dom-1");
  });

  it("ProblemFilesView renders backup_restore action without calling onOpenDocumentLine", async () => {
    const item: ProblemFileItem = {
      document_id: "doc-corrupt",
      relative_path: "notes/unreadable.md",
      title: "损坏文件",
      issues: ["ingest_failure"],
      readable: false,
      ingest_error: "文件未挂载或读取失败",
      pii_hits: [],
      external_exposure_status: "not_exposed",
      exposed_domains: [],
      target_action: "backup_restore",
    };
    vi.mocked(passagesApiClient.listProblemFiles).mockResolvedValueOnce({
      items: [item],
      total: 1,
    });
    const onOpenDocumentLine = vi.fn();
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <ProblemFilesView onOpenDocumentLine={onOpenDocumentLine} />
      </QueryClientProvider>,
    );
    const jumpBtn = await screen.findByTestId("problem-file-jump-doc-corrupt");
    expect(jumpBtn.textContent).toContain("前往备份与恢复");
    await user.click(jumpBtn);
    expect(onOpenDocumentLine).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/settings/backup");
  });

  it("SearchConceptPreviewPanel shows honest empty states for zero, passage-only, concept-only, and mixed results", () => {
    const { rerender } = render(
      <SearchConceptPreviewPanel
        concept={null}
        detail={null}
        hasAnyConcepts={false}
        hasAnyPassages={false}
        onOpenConcept={vi.fn()}
      />,
    );
    expect(screen.getByText("没有匹配的概念或原段")).toBeTruthy();

    rerender(
      <SearchConceptPreviewPanel
        concept={null}
        detail={null}
        hasAnyConcepts={false}
        hasAnyPassages={true}
        onOpenConcept={vi.fn()}
      />,
    );
    expect(screen.getByText("选择左侧任意原段查看上下文与相关记录。")).toBeTruthy();

    rerender(
      <SearchConceptPreviewPanel
        concept={null}
        detail={null}
        hasAnyConcepts={true}
        hasAnyPassages={false}
        onOpenConcept={vi.fn()}
      />,
    );
    expect(screen.getByText("选择左侧任意概念查看只读摘要与核心要点。")).toBeTruthy();

    rerender(
      <SearchConceptPreviewPanel
        concept={null}
        detail={null}
        hasAnyConcepts={true}
        hasAnyPassages={true}
        onOpenConcept={vi.fn()}
      />,
    );
    expect(screen.getByText("选择左侧任意概念或原段查看只读详情。")).toBeTruthy();
  });

  it("SearchPassageCard supports keyboard selection via Enter and Space on its body button", async () => {
    const onSelect = vi.fn();
    const passage = {
      passage_id: "p-kb",
      document_id: "doc-1",
      relative_path: "notes/kb.md",
      document_title: "键盘可达测试",
      passage_kind: "prose",
      start_line: 3,
      end_line: 3,
      content: "支持键盘选中这条原段。",
      block_id: null,
      event_date: "2026-04-12",
      match_mode: "same_passage",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
    } as unknown as PassageRecord;
    const user = userEvent.setup();
    render(
      <SearchPassageCard
        passage={passage}
        selected={false}
        onSelect={onSelect}
        onOpenDocument={vi.fn()}
      />,
    );
    const selectBtn = screen.getByTestId("passage-select-p-kb");
    selectBtn.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("passage-matched-alias-p-kb")).toBeNull();
  });

  it("SearchPassageCard and preview panel mark alias-only hits with the matched form (ADR-113)", () => {
    const passage = {
      passage_id: "p-alias",
      document_id: "doc-1",
      relative_path: "notes/prompt-guide.md",
      document_title: "Prompt Engineering",
      passage_kind: "prose",
      start_line: 5,
      end_line: 5,
      content: "Write clear prompt templates for LLM tasks.",
      block_id: null,
      event_date: "2026-06-10",
      match_mode: "same_passage",
      matched_alias: "prompt",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
    } as unknown as PassageRecord;
    render(<SearchPassageCard passage={passage} selected={false} onOpenDocument={vi.fn()} />);
    expect(screen.getByTestId("passage-matched-alias-p-alias").textContent).toBe("别名：prompt");
    cleanup();
    const qc = createInteractiveQueryClient();
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValueOnce({
      document: { id: "doc-1", relative_path: "notes/prompt-guide.md" },
      content_markdown: "# Prompt Engineering\n\nWrite clear prompt templates.",
      wikilinks: [],
      mentioned_concepts: [],
      source_tags: [],
      resolved_domains: [],
      ai_policy_decision: { allowed: true },
    } as never);
    render(
      <QueryClientProvider client={qc}>
        <SearchPassagePreviewPanel passage={passage} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("passage-preview-matched-alias").textContent).toBe("别名：prompt");
  });

  it("SearchWorkbenchView clears hidden selection on scope change and shows focus tooltips", async () => {
    const passage = {
      passage_id: "p-scope",
      document_id: "doc-1",
      relative_path: "notes/scope.md",
      document_title: "范围切换文档",
      passage_kind: "prose",
      start_line: 4,
      end_line: 4,
      content: "范围切换原段正文。",
      block_id: null,
      event_date: "2026-05-01",
      match_mode: "same_passage",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
    } as unknown as PassageRecord;

    vi.mocked(apiClient.search).mockResolvedValue({
      concepts: [
        {
          id: "c-scope",
          name: "缓存策略",
          domain_id: "d-1",
          summary: "缓存摘要",
          aliases: [],
          has_pii: false,
          pending_key: null,
        },
      ],
      documents: [],
    } as never);
    vi.mocked(passagesApiClient.searchPassages).mockResolvedValue({
      items: [passage],
      total: 1,
      next_cursor: null,
      cursor_invalidated: false,
    });

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <SearchWorkbenchView initialQuery="缓存" onOpenConcept={vi.fn()} onOpenDocument={vi.fn()} />
      </QueryClientProvider>,
    );

    const passageBtn = await screen.findByTestId("passage-select-p-scope");
    // 默认未点击任何条目时不展开右侧预览栏
    expect(screen.queryByTestId("side-panel")).toBeNull();

    // 点击原段展开右栏，再次点击取消选中并自动收起
    await user.click(passageBtn);
    expect(await screen.findByTestId("passage-preview-panel")).toBeTruthy();
    await user.click(passageBtn);
    expect(screen.queryByTestId("side-panel")).toBeNull();

    // 再次展开后切换范围页签清理残留并收起右栏
    await user.click(passageBtn);
    expect(await screen.findByTestId("passage-preview-panel")).toBeTruthy();

    const scopeSeg = screen.getByTestId("search-scope-segmented");
    await user.click(within(scopeSeg).getByText("概念"));
    expect(screen.queryByTestId("passage-preview-panel")).toBeNull();
    expect(screen.queryByTestId("side-panel")).toBeNull();

    await user.click(within(scopeSeg).getByText("全部"));
    expect(screen.queryByTestId("side-panel")).toBeNull();

    // 点击概念展开右栏，点关闭按钮收起
    await user.click(screen.getByText("缓存策略"));
    expect(await screen.findByTestId("preview-open-concept")).toBeTruthy();
    await user.click(screen.getByTestId("search-preview-close"));
    expect(screen.queryByTestId("side-panel")).toBeNull();

    // 再次点击概念后切到「原段」自动收起
    await user.click(screen.getByText("缓存策略"));
    expect(await screen.findByTestId("preview-open-concept")).toBeTruthy();
    await user.click(within(scopeSeg).getByText("原段"));
    expect(screen.queryByTestId("preview-open-concept")).toBeNull();
    expect(screen.queryByTestId("side-panel")).toBeNull();

    const tutorialSwitch = screen.getByTestId("search-tutorial-switch");
    tutorialSwitch.focus();
    expect(await screen.findByText("教程类原段排到最前，不做筛选")).toBeTruthy();
  });

  it("SearchPassageCard collapses long passages by default and toggles without selecting (#309)", async () => {
    const onSelect = vi.fn();
    const longListContent = Array.from(
      { length: 12 },
      (_, idx) => `- 步骤 ${idx + 1}：核对配置项`,
    ).join("\n");
    const longPassage = {
      passage_id: "p-long-list",
      document_id: "doc-1",
      relative_path: "notes/flow.md",
      document_title: "长列表文档",
      passage_kind: "list",
      start_line: 10,
      end_line: 21,
      content: longListContent,
      block_id: null,
      event_date: "2026-06-15",
      match_mode: "same_passage",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
    } as unknown as PassageRecord;
    const shortPassage = {
      ...longPassage,
      passage_id: "p-short",
      passage_kind: "prose",
      end_line: 10,
      content: "这是一段短正文，不需要折叠按钮。",
    } as unknown as PassageRecord;

    const user = userEvent.setup();
    render(
      <>
        <SearchPassageCard passage={longPassage} onSelect={onSelect} onOpenDocument={vi.fn()} />
        <SearchPassageCard passage={shortPassage} onSelect={onSelect} onOpenDocument={vi.fn()} />
      </>,
    );

    const longBody = screen.getByTestId("passage-select-p-long-list").querySelector("div, p");
    expect(longBody?.className).toContain("whitespace-pre-wrap");
    expect(longBody?.className).toContain("line-clamp-8");
    expect(longBody?.getAttribute("data-collapsed")).toBe("true");
    const toggleBtn = screen.getByTestId("passage-toggle-content-p-long-list");
    expect(toggleBtn.textContent).toBe("展开全文");
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");

    await user.click(toggleBtn);
    expect(longBody?.className).not.toContain("line-clamp-8");
    expect(longBody?.getAttribute("data-collapsed")).toBe("false");
    expect(toggleBtn.textContent).toBe("收起");
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(onSelect).not.toHaveBeenCalled();

    await user.click(toggleBtn);
    expect(longBody?.className).toContain("line-clamp-8");
    expect(longBody?.getAttribute("data-collapsed")).toBe("true");
    expect(toggleBtn.textContent).toBe("展开全文");
    expect(onSelect).not.toHaveBeenCalled();

    expect(screen.queryByTestId("passage-toggle-content-p-short")).toBeNull();
    const shortBody = screen.getByTestId("passage-select-p-short").querySelector("div, p");
    expect(shortBody?.getAttribute("data-collapsed")).toBe("false");

    const longProsePassage = {
      ...shortPassage,
      passage_id: "p-long-prose",
      content: "这是一段没有换行符的超长正文。".repeat(30),
    } as unknown as PassageRecord;
    render(<SearchPassageCard passage={longProsePassage} onOpenDocument={vi.fn()} />);
    expect(screen.getByTestId("passage-toggle-content-p-long-prose").textContent).toBe("展开全文");
  });

  it("isPassageContentCollapsible handles exact line, char, CRLF, and empty boundaries (#309)", () => {
    expect(isPassageContentCollapsible("")).toBe(false);
    expect(isPassageContentCollapsible("a".repeat(360))).toBe(false);
    expect(isPassageContentCollapsible("a".repeat(361))).toBe(true);
    expect(
      isPassageContentCollapsible(Array.from({ length: 8 }, (_, i) => `L${i}`).join("\n")),
    ).toBe(false);
    expect(
      isPassageContentCollapsible(Array.from({ length: 9 }, (_, i) => `L${i}`).join("\n")),
    ).toBe(true);
    expect(
      isPassageContentCollapsible(Array.from({ length: 8 }, (_, i) => `L${i}`).join("\r\n")),
    ).toBe(false);
    expect(
      isPassageContentCollapsible(Array.from({ length: 9 }, (_, i) => `L${i}`).join("\r\n")),
    ).toBe(true);
  });

  it("SearchPassageCard keeps unified toggle labels and independent aria-expanded for context and followups (#314)", async () => {
    vi.mocked(passagesApiClient.getPassageContext).mockResolvedValueOnce({
      target: {} as PassageRecord,
      before: [],
      after: [],
    });
    vi.mocked(passagesApiClient.getPassageFollowups).mockResolvedValueOnce({
      passage_id: "p-footer",
      items: [],
      total: 0,
    });
    const passage = {
      passage_id: "p-footer",
      document_id: "doc-1",
      relative_path: "notes/footer.md",
      document_title: "页脚交互测试",
      passage_kind: "prose",
      start_line: 1,
      end_line: 1,
      content: "统一上下文与相关记录折叠交互。",
      block_id: null,
      event_date: "2026-06-15",
      match_mode: "same_passage",
      anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
      pii_tagged: false,
      followup_count: 2,
    } as unknown as PassageRecord;

    const user = userEvent.setup();
    render(<SearchPassageCard passage={passage} onOpenDocument={vi.fn()} />);

    const ctxBtn = screen.getByTestId("passage-expand-context-p-footer");
    const followupsBtn = screen.getByTestId("passage-toggle-followups-p-footer");
    expect(ctxBtn.textContent).toBe("上下文");
    expect(ctxBtn.getAttribute("aria-expanded")).toBe("false");
    expect(followupsBtn.textContent).toBe("相关记录 2");
    expect(followupsBtn.getAttribute("aria-expanded")).toBe("false");

    await user.click(followupsBtn);
    expect(followupsBtn.textContent).toBe("相关记录 2");
    expect(followupsBtn.getAttribute("aria-expanded")).toBe("true");
    expect(ctxBtn.getAttribute("aria-expanded")).toBe("false");

    await user.click(ctxBtn);
    expect(ctxBtn.textContent).toBe("上下文");
    expect(ctxBtn.getAttribute("aria-expanded")).toBe("true");
    expect(followupsBtn.getAttribute("aria-expanded")).toBe("true");
  });
});
