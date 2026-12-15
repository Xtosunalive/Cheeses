// @vitest-environment happy-dom
import { SearchConceptPreviewPanel } from "@/features/search/SearchConceptPreviewPanel";
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { SearchPassageFollowups } from "@/features/search/SearchPassageFollowups";
import { SearchPassagePreviewPanel } from "@/features/search/SearchPassagePreviewPanel";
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
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getDocumentDetail: vi.fn(),
  },
}));

vi.mock("@/lib/api-client-passages", () => ({
  passagesApiClient: {
    listProblemFiles: vi.fn(),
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
});
