// @vitest-environment happy-dom
import { ConceptsOverviewGroups } from "@/features/glossary/ConceptsOverviewGroups";
import { useCertifiedConceptEditor } from "@/features/glossary/useCertifiedConceptEditor";
import {
  GraphEmptyState,
  GraphErrorState,
  GraphLoadingState,
} from "@/features/graph/GraphViewStates";
import { apiClient } from "@/lib/api-client";
import { type ConceptDetailResponse, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntApp } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => cleanup());

const stubDetail: ConceptDetailResponse = {
  concept: {
    id: "c-1",
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: "Alpha",
    aliases: [],
    summary: "Summary",
    key_points: ["P1", "P2"],
    properties: {},
    tags: [],
    evidence: [],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/c-1.md",
    ontology_version: 1,
  },
  file_sha256: "sha-1",
  free_body_markdown: "",
  all_sources_removed: false,
  evidence: [],
  relations: [],
  pending_relations: [],
};

function EditorHarness(props: { onTitleResolved: (t: string) => void }) {
  const editor = useCertifiedConceptEditor("c-1", props.onTitleResolved);
  return (
    <div>
      <span data-testid="edit-mode">{String(editor.editMode)}</span>
      <span data-testid="loaded-name">{editor.data?.concept.name ?? ""}</span>
      <button type="button" onClick={editor.enterEditMode}>
        enter
      </button>
      <button type="button" onClick={editor.exitEditMode}>
        exit
      </button>
    </div>
  );
}

describe("M38 extracted frontend modules (pure unit tests)", () => {
  it("renders GraphViewStates loading, error retry, and empty action", () => {
    const onRetry = vi.fn();
    const onGoToConcepts = vi.fn();

    const { rerender } = render(<GraphLoadingState />);
    expect(document.querySelector(".ant-spin")).not.toBeNull();

    rerender(<GraphErrorState error={new Error("boom")} onRetry={onRetry} />);
    expect(screen.getByTestId("graph-error-state")).toBeTruthy();
    fireEvent.click(screen.getByTestId("query-error-state-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<GraphEmptyState onGoToConcepts={onGoToConcepts} />);
    expect(screen.getByTestId("graph-empty-state")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往概念库" }));
    expect(onGoToConcepts).toHaveBeenCalledTimes(1);
  });

  it("renders ConceptsOverviewGroups loading, error, and empty states", () => {
    const onRetry = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const baseProps = {
      listLoading: true,
      isError: false,
      error: null,
      onRetry,
      showClusters: false,
      clusters: [],
      items: [],
      visibleItems: [],
      status: "all" as const,
      isGridTab: true,
      displayGroups: [],
      groupBy: "domain" as const,
      groupSummaryTotalsByKey: undefined,
      cols: 3,
      pageSize: 9,
      displayPage: 1,
      hoveredCardKey: null,
      excludedPendingKeys: new Set<string>(),
      emptyState: <div>EMPTY_MARKER</div>,
      onPageChange: vi.fn(),
      onHoverCardKeyChange: vi.fn(),
      onOpenGroup: vi.fn(),
      onOpenCard: vi.fn(),
      onJump: vi.fn(),
      onOpenPending: vi.fn(),
      onOpenCertified: vi.fn(),
    };

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ConceptsOverviewGroups {...baseProps} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("concept-list-loading")).toBeTruthy();

    rerender(
      <QueryClientProvider client={qc}>
        <ConceptsOverviewGroups
          {...baseProps}
          listLoading={false}
          isError
          error={new Error("err")}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("query-error-state-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={qc}>
        <ConceptsOverviewGroups {...baseProps} listLoading={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("concept-list-empty")).toBeTruthy();
    expect(screen.getByText("EMPTY_MARKER")).toBeTruthy();
  });

  it("drives useCertifiedConceptEditor load, enterEditMode, and exitEditMode", async () => {
    const spy = vi.spyOn(apiClient, "getConceptDetail").mockResolvedValue(stubDetail);
    const listSpy = vi.spyOn(apiClient, "listConcepts").mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    const onTitleResolved = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <EditorHarness onTitleResolved={onTitleResolved} />
        </AntApp>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("loaded-name").textContent).toBe("Alpha"));
    expect(onTitleResolved).toHaveBeenCalledWith("Alpha");
    expect(screen.getByTestId("edit-mode").textContent).toBe("false");

    fireEvent.click(screen.getByText("enter"));
    expect(screen.getByTestId("edit-mode").textContent).toBe("true");

    fireEvent.click(screen.getByText("exit"));
    expect(screen.getByTestId("edit-mode").textContent).toBe("false");
    spy.mockRestore();
    listSpy.mockRestore();
  });
});
