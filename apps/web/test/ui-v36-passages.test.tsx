// @vitest-environment happy-dom
import { SearchConceptPreviewPanel } from "@/features/search/SearchConceptPreviewPanel";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassageFollowups } from "@/features/search/SearchPassageFollowups";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
import { SearchWorkbenchView } from "@/features/search/SearchWorkbenchView";
import { hitToConceptDisplayNode } from "@/features/search/search-workbench-helpers";
import { DocumentAuthorSection } from "@/features/sources/DocumentAuthorSection";
import { DocumentMismatchBanner } from "@/features/sources/DocumentMismatchBanner";
import { MismatchReassignModal } from "@/features/sources/MismatchReassignModal";
import { ProblemFilesView } from "@/features/sources/ProblemFilesView";
import { extractDocumentParagraphCandidates } from "@/features/sources/problem-files-helpers";
import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import type { PassageRecord, ProblemFileItem, ProblemFileNeedsReviewLink } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", () => ({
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
    rebindPassageLink: vi.fn(),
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

  it("excludes YAML frontmatter and Markdown headings from reassign candidates", () => {
    const md = [
      "---",
      "date: 2026-12-10",
      "---",
      "# 一级标题",
      "",
      "## 二级标题",
      "第一段正文内容。",
      "",
      "第二段正文内容。",
    ].join("\n");
    const candidates = extractDocumentParagraphCandidates(md);
    expect(candidates.map((c) => c.excerpt)).toEqual(["第一段正文内容。", "第二段正文内容。"]);
    expect(candidates[0]?.lineStart).toBe(7);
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

  it("MismatchReassignModal does not auto-select first candidate and renders error state on failure", async () => {
    const item: ProblemFileItem = {
      document_id: "doc-1",
      relative_path: "notes/a.md",
      title: "a.md",
      issues: ["needs_review"],
      ingest_error: null,
      pii_hits: [],
      needs_review_links: [],
      external_exposure_status: "not_exposed",
      exposed_domains: [],
    };
    const link: ProblemFileNeedsReviewLink = {
      link_id: "link-1",
      side: "source",
      relation_type: "followup",
      exact: "原段",
      last_start_line: 3,
      last_end_line: 3,
      peer_document_id: "doc-2",
      peer_relative_path: "notes/b.md",
      peer_hidden: false,
    };

    vi.mocked(apiClient.getDocumentDetail).mockResolvedValueOnce({
      content_markdown: "# 标题\n\n可选第一段。\n\n可选第二段。",
    } as never);

    const qc1 = createInteractiveQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc1}>
        <MismatchReassignModal
          open
          item={item}
          link={link}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("可选第一段。")).toBeTruthy();
    });
    expect(screen.queryByText("# 标题")).toBeNull();

    const confirmBtn = screen.getByRole("button", { name: "确认定位" }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    await user.click(screen.getByText("可选第二段。"));
    expect(confirmBtn.disabled).toBe(false);

    cleanup();

    vi.mocked(apiClient.getDocumentDetail).mockRejectedValueOnce(new Error("read failed"));
    const qc2 = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={qc2}>
        <MismatchReassignModal
          open
          item={item}
          link={link}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("mismatch-reassign-error")).toBeTruthy();
    });
  });

  it("DocumentMismatchBanner surfaces error state when problem-files query fails", async () => {
    vi.mocked(passagesApiClient.listProblemFiles).mockRejectedValueOnce(new Error("network down"));
    const qc = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <DocumentMismatchBanner documentId="doc-1" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("doc-mismatch-banner-error")).toBeTruthy();
    });
  });

  it("SearchPassageCard expands anchor followups and marks candidate with source=basePassage", async () => {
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
      score: 1,
      pii_tagged: false,
      links: [],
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
          linked: null,
        },
      ],
    });

    const onMarkFollowup = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(
      <SearchPassageCard
        passage={passage}
        onMarkFollowup={onMarkFollowup}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByText("分散")).toBeTruthy();
    expect(screen.getByText("日期未知")).toBeTruthy();
    expect(screen.getByText("后续记录 1")).toBeTruthy();

    await user.click(screen.getByTestId("passage-toggle-followups-p-1"));
    await waitFor(() => {
      expect(screen.getByTestId("followup-mark-corrects-p-2")).toBeTruthy();
    });
    expect(screen.getByText("2026-06-10")).toBeTruthy();
    await user.click(screen.getByTestId("followup-mark-corrects-p-2"));
    expect(onMarkFollowup).toHaveBeenCalledWith(passage, candPassage, "corrects");
  });

  it("SearchPassageFollowups renders loading, empty, error, and confirmed undo states", () => {
    const base = { passage_id: "p-1" } as unknown as PassageRecord;
    const { rerender } = render(
      <SearchPassageFollowups
        basePassage={base}
        loading
        error={null}
        items={[]}
        onRetry={vi.fn()}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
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
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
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
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-followups-empty")).toBeTruthy();
  });

  it("SearchPassageFollowups hides corrects/followup when candidate is strictly earlier than base", () => {
    const juneBase = {
      passage_id: "p-june",
      document_id: "doc-june",
      relative_path: "notes/fix.md",
      document_title: "六月复查",
      event_date: "2026-06-10",
    } as unknown as PassageRecord;
    const aprilCand = {
      passage_id: "p-april",
      document_id: "doc-april",
      relative_path: "notes/old.md",
      document_title: "四月排查",
      start_line: 3,
      end_line: 3,
      content: "四月初判。",
      event_date: "2026-04-12",
      pii_tagged: false,
    } as unknown as PassageRecord;
    const undatedCand = {
      ...aprilCand,
      passage_id: "p-undated",
      event_date: null,
    } as unknown as PassageRecord;

    render(
      <SearchPassageFollowups
        basePassage={juneBase}
        loading={false}
        error={null}
        items={[
          { passage: aprilCand, matched_anchors: [{ kind: "code", value: "r72" }], linked: null },
          { passage: undatedCand, matched_anchors: [{ kind: "code", value: "r72" }], linked: null },
        ]}
        onRetry={vi.fn()}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("followup-mark-corrects-p-april")).toBeNull();
    expect(screen.queryByTestId("followup-mark-followup-p-april")).toBeNull();
    expect(screen.getByTestId("followup-mark-same_event-p-april")).toBeTruthy();

    expect(screen.getByTestId("followup-mark-corrects-p-undated")).toBeTruthy();
    expect(screen.getByTestId("followup-mark-followup-p-undated")).toBeTruthy();
    expect(screen.getByTestId("followup-mark-same_event-p-undated")).toBeTruthy();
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

  it("SearchPassagePreviewPanel renders passage metadata, content, and followups", async () => {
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

    render(
      <SearchPassagePreviewPanel
        passage={passage}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-preview-panel")).toBeTruthy();
    expect(screen.getByText("结算服务 Redis 升级排查")).toBeTruthy();
    expect(screen.getByText("2026-04-12")).toBeTruthy();
    expect(screen.getByText("r72")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("passage-followups-empty")).toBeTruthy();
    });
  });

  it("ProblemFilesView renders backup_restore action without calling onOpenDocumentLine", async () => {
    const item: ProblemFileItem = {
      document_id: "__cheeses_passage_links__",
      relative_path: ".cheeses/passage-links.json",
      title: "原段关联索引文件",
      issues: ["ingest_failure"],
      ingest_error:
        "关联文件已损坏，无法解析；原段检索已降级为无关联模式，请修复该文件或从备份恢复",
      pii_hits: [],
      needs_review_links: [],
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
    const jumpBtn = await screen.findByTestId("problem-file-jump-__cheeses_passage_links__");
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
    expect(screen.getByText("选择左侧任意原段查看上下文与后续记录。")).toBeTruthy();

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
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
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
    render(
      <SearchPassageCard
        passage={passage}
        selected={false}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-matched-alias-p-alias").textContent).toBe("别名：prompt");
    cleanup();
    render(
      <SearchPassagePreviewPanel
        passage={passage}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByTestId("passage-preview-matched-alias").textContent).toBe("别名：prompt");
  });

  it("SearchPassagePreviewPanel hides expand-context button when both sides are exhausted and expands when lookahead finds more", async () => {
    const makeRecord = (id: string, content: string) =>
      ({
        passage_id: id,
        document_id: "doc-1",
        relative_path: "notes/ctx.md",
        document_title: "短文档测试",
        passage_kind: "prose",
        start_line: 2,
        end_line: 2,
        content,
        block_id: null,
        event_date: "2026-04-12",
        match_mode: "same_passage",
        anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
        pii_tagged: false,
      }) as unknown as PassageRecord;

    const target = makeRecord("p-short", "中间段");
    vi.mocked(passagesApiClient.getPassageContext).mockResolvedValueOnce({
      target,
      before: [makeRecord("p-b1", "前一段")],
      after: [makeRecord("p-a1", "后一段")],
    });

    const { unmount } = render(
      <SearchPassagePreviewPanel
        passage={target}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("前一段")).toBeTruthy();
      expect(screen.getByText("后一段")).toBeTruthy();
    });
    expect(screen.queryByTestId("passage-preview-more-context")).toBeNull();
    unmount();

    const targetLong = makeRecord("p-long", "长文档中间段");
    vi.mocked(passagesApiClient.getPassageContext)
      .mockResolvedValueOnce({
        target: targetLong,
        before: [makeRecord("p-b0", "更早一段"), makeRecord("p-b1", "紧邻前一段")],
        after: [],
      })
      .mockResolvedValueOnce({
        target: targetLong,
        before: [makeRecord("p-b0", "更早一段"), makeRecord("p-b1", "紧邻前一段")],
        after: [],
      });

    const user = userEvent.setup();
    render(
      <SearchPassagePreviewPanel
        passage={targetLong}
        onMarkFollowup={vi.fn(async () => undefined)}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    const moreBtn = await screen.findByTestId("passage-preview-more-context");
    expect(screen.getByText("紧邻前一段")).toBeTruthy();
    expect(screen.queryByText("更早一段")).toBeNull();
    await user.click(moreBtn);
    await waitFor(() => {
      expect(screen.getByText("更早一段")).toBeTruthy();
      expect(screen.queryByTestId("passage-preview-more-context")).toBeNull();
    });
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
});
