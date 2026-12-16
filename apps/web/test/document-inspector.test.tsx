// @vitest-environment happy-dom
import { DocumentInspector } from "@/features/sources/DocumentInspector";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client-passages", () => ({
  passagesApiClient: {
    getDocumentReferences: vi.fn(
      async (_id: string, query: { direction: "outgoing" | "incoming" }) => ({
        document_id: "doc-1",
        direction: query.direction,
        document_count: 0,
        occurrence_count: 0,
        items: [],
        next_cursor: null,
      }),
    ),
  },
}));

describe("DocumentInspector (M37 Step 0 pure split)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders SidePanel with frontmatter and mentioned concepts sections", () => {
    setupDomShims();
    const qc = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <DocumentInspector
          documentId="doc-1"
          authorUserId={null}
          contentMarkdown={"---\nowner: ops\n---\n# 测试文档\n\n正文"}
          relativePath="notes/test.md"
          libraryName="demo"
          sourceTags={["ops"]}
          resolvedDomains={[]}
          customDomains={[]}
          domainTogglePendingId={null}
          onOpenZone={vi.fn()}
          onToggleDocumentDomain={vi.fn()}
          enrichedMentions={[]}
          pendingMentions={[]}
          certifiedMentions={[]}
          activeEntityKey={null}
          activeLineIndex={0}
          docCertifiedEntityById={new Map()}
          onSelectConceptEntity={vi.fn()}
          onClearHighlight={vi.fn()}
          onRejectPending={vi.fn()}
          isRejecting={false}
          onOpenEditDrawer={vi.fn()}
          onJumpLineIndex={vi.fn()}
          onOpenFullConcept={vi.fn()}
          onOpenInGraph={vi.fn()}
          onRunDiscovery={vi.fn()}
          isDiscovering={false}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("side-panel")).toBeTruthy();
    expect(screen.getByTestId("document-frontmatter-section")).toBeTruthy();
    expect(screen.getByTestId("doc-references-outgoing")).toBeTruthy();
    expect(screen.getByTestId("doc-references-incoming")).toBeTruthy();
    expect(screen.getByText("ops")).toBeTruthy();
  });
});
