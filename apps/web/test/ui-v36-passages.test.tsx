// @vitest-environment happy-dom
import { SearchPassageCard } from "@/features/search/SearchPassageCard";
import { hitToConceptDisplayNode } from "@/features/search/search-workbench-helpers";
import { DocumentMismatchBanner } from "@/features/sources/DocumentMismatchBanner";
import { MismatchReassignModal } from "@/features/sources/MismatchReassignModal";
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

  it("SearchPassageCard renders match mode, fallback date, and invokes onMarkLink", async () => {
    const passage = {
      passage_id: "p-1",
      document_id: "doc-1",
      relative_path: "notes/p.md",
      document_title: "测试文档",
      passage_kind: "prose",
      start_line: 4,
      end_line: 5,
      content: "测试原段正文。",
      block_id: null,
      event_date: null,
      match_mode: "scattered",
      score: 1,
      pii_tagged: false,
      links: [],
    } as unknown as PassageRecord;
    const onMarkLink = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(
      <SearchPassageCard
        passage={passage}
        canMarkLink
        onMarkLink={onMarkLink}
        onUndoLink={vi.fn(async () => undefined)}
        onOpenDocument={vi.fn()}
      />,
    );
    expect(screen.getByText("分散")).toBeTruthy();
    expect(screen.getByText("日期未知")).toBeTruthy();
    await user.click(screen.getByTestId("passage-mark-corrects-p-1"));
    expect(onMarkLink).toHaveBeenCalledWith(passage, "corrects");
  });
});
