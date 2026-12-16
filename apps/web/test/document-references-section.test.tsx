// @vitest-environment happy-dom
import { DocumentReferencesSection } from "@/features/sources/DocumentReferencesSection";
import { passagesApiClient } from "@/lib/api-client-passages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

vi.mock("@/lib/api-client-passages", () => ({
  passagesApiClient: {
    getDocumentReferences: vi.fn(),
  },
}));

describe("DocumentReferencesSection (M37 / 剧本 27)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders outgoing and incoming independently with counts, pagination, and click-to-line navigation", async () => {
    vi.mocked(passagesApiClient.getDocumentReferences).mockImplementation(async (_id, query) => {
      if (query.direction === "outgoing") {
        return {
          document_id: "doc-focus",
          direction: "outgoing",
          document_count: 1,
          occurrence_count: 1,
          items: [
            {
              document_id: "doc-target",
              relative_path: "ops/checklist.md",
              title: "回滚检查单",
              dir_path: "ops",
              author_user_id: null,
              occurrences: [
                {
                  link_kind: "wikilink",
                  source_line: 4,
                  source_column: 1,
                  source_offset: 20,
                  raw_target: "checklist#步骤",
                  display_text: null,
                  excerpt: "参考 [[checklist#步骤]]",
                  subpath_kind: "heading",
                  subpath: "步骤",
                  target_line: 12,
                  target_subpath_missing: false,
                },
              ],
            },
          ],
          next_cursor: null,
        };
      }
      if (query.cursor === "page-2") {
        return {
          document_id: "doc-focus",
          direction: "incoming",
          document_count: 2,
          occurrence_count: 3,
          items: [
            {
              document_id: "doc-in-2",
              relative_path: "notes/review.md",
              title: "复查",
              dir_path: "notes",
              author_user_id: null,
              occurrences: [
                {
                  link_kind: "markdown",
                  source_line: 9,
                  source_column: 1,
                  source_offset: 50,
                  raw_target: "../ops/checklist.md",
                  display_text: "检查单",
                  excerpt: "见检查单",
                  subpath_kind: null,
                  subpath: null,
                  target_line: null,
                  target_subpath_missing: false,
                },
              ],
            },
          ],
          next_cursor: null,
        };
      }
      return {
        document_id: "doc-focus",
        direction: "incoming",
        document_count: 2,
        occurrence_count: 3,
        items: [
          {
            document_id: "doc-in-1",
            relative_path: "notes/scene.md",
            title: "现场",
            dir_path: "notes",
            author_user_id: null,
            occurrences: [
              {
                link_kind: "wikilink",
                source_line: 6,
                source_column: 1,
                source_offset: 30,
                raw_target: "checklist",
                display_text: null,
                excerpt: "现场第一次引用",
                subpath_kind: null,
                subpath: null,
                target_line: null,
                target_subpath_missing: false,
              },
              {
                link_kind: "wikilink",
                source_line: 14,
                source_column: 1,
                source_offset: 90,
                raw_target: "checklist",
                display_text: null,
                excerpt: "现场第二次引用",
                subpath_kind: null,
                subpath: null,
                target_line: null,
                target_subpath_missing: false,
              },
            ],
          },
        ],
        next_cursor: "page-2",
      };
    });

    const onOpenDocument = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(
      <DocumentReferencesSection documentId="doc-focus" onOpenDocument={onOpenDocument} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("doc-ref-group-outgoing-doc-target")).toBeTruthy();
      expect(screen.getByTestId("doc-ref-group-incoming-doc-in-1")).toBeTruthy();
    });
    expect(screen.getByText("1 篇 1 处")).toBeTruthy();
    expect(screen.getByText("2 篇 3 处")).toBeTruthy();

    await user.click(screen.getByTestId("doc-ref-occ-outgoing-doc-target-4"));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-target", 12);

    await user.click(screen.getByTestId("doc-ref-occ-incoming-doc-in-1-14"));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-in-1", 14);

    // 反向引用独立翻页不影响正向引用
    await user.click(screen.getByTestId("doc-ref-load-more-incoming"));
    await waitFor(() => {
      expect(screen.getByTestId("doc-ref-group-incoming-doc-in-2")).toBeTruthy();
    });
    expect(screen.getByTestId("doc-ref-group-outgoing-doc-target")).toBeTruthy();
  });

  it("shows independent error state for one direction without breaking the other", async () => {
    vi.mocked(passagesApiClient.getDocumentReferences).mockImplementation(async (_id, query) => {
      if (query.direction === "outgoing") {
        throw new Error("outgoing failed");
      }
      return {
        document_id: "doc-focus",
        direction: "incoming",
        document_count: 0,
        occurrence_count: 0,
        items: [],
        next_cursor: null,
      };
    });

    renderWithQuery(<DocumentReferencesSection documentId="doc-focus" />);
    await waitFor(() => {
      expect(screen.getByTestId("doc-ref-empty-incoming")).toBeTruthy();
    });
    expect(screen.getByText(/outgoing failed/)).toBeTruthy();
  });

  it("handles target_subpath_missing fallback and cursor_invalidated reload cleanly", async () => {
    let incomingCalls = 0;
    vi.mocked(passagesApiClient.getDocumentReferences).mockImplementation(async (_id, query) => {
      if (query.direction === "outgoing") {
        return {
          document_id: "doc-focus",
          direction: "outgoing",
          document_count: 1,
          occurrence_count: 1,
          items: [
            {
              document_id: "doc-target",
              relative_path: "ops/checklist.md",
              title: "回滚检查单",
              dir_path: "ops",
              author_user_id: null,
              occurrences: [
                {
                  link_kind: "wikilink",
                  source_line: 3,
                  source_column: 1,
                  source_offset: 10,
                  raw_target: "checklist#已删标题",
                  display_text: null,
                  excerpt: "参考 [[checklist#已删标题]]",
                  subpath_kind: "heading",
                  subpath: "已删标题",
                  target_line: null,
                  target_subpath_missing: true,
                },
              ],
            },
          ],
          next_cursor: null,
        };
      }
      incomingCalls += 1;
      if (query.cursor === "stale-cursor") {
        return {
          document_id: "doc-focus",
          direction: "incoming",
          document_count: 0,
          occurrence_count: 0,
          items: [],
          next_cursor: null,
          cursor_invalidated: true,
        };
      }
      return {
        document_id: "doc-focus",
        direction: "incoming",
        document_count: 1,
        occurrence_count: 1,
        items: [
          {
            document_id: "doc-in",
            relative_path: "notes/in.md",
            title: "引用方",
            dir_path: "notes",
            author_user_id: null,
            occurrences: [
              {
                link_kind: "wikilink",
                source_line: 2,
                source_column: 1,
                source_offset: 5,
                raw_target: "focus",
                display_text: null,
                excerpt: "引用正文",
                subpath_kind: null,
                subpath: null,
                target_line: null,
                target_subpath_missing: false,
              },
            ],
          },
        ],
        next_cursor: incomingCalls === 1 ? "stale-cursor" : null,
      };
    });

    const onOpenDocument = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(
      <DocumentReferencesSection documentId="doc-focus" onOpenDocument={onOpenDocument} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("doc-ref-occ-outgoing-doc-target-3")).toBeTruthy();
      expect(screen.getByTestId("doc-ref-load-more-incoming")).toBeTruthy();
    });

    // target_subpath_missing 降级仅打开原文件（不传行号）
    await user.click(screen.getByTestId("doc-ref-occ-outgoing-doc-target-3"));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-target");

    // 游标失效时弹出警告并可一键重新加载
    await user.click(screen.getByTestId("doc-ref-load-more-incoming"));
    await waitFor(() => {
      expect(screen.getByTestId("doc-ref-refresh-incoming")).toBeTruthy();
    });
    await user.click(screen.getByTestId("doc-ref-refresh-incoming"));
    await waitFor(() => {
      expect(screen.queryByTestId("doc-ref-refresh-incoming")).toBeNull();
    });
  });
});
