// @vitest-environment happy-dom
import { DocumentInspector } from "@/features/sources/DocumentInspector";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

function InspectorHarness() {
  const qc = createInteractiveQueryClient();
  return (
    <QueryClientProvider client={qc}>
      <DocumentInspector
        documentId="doc-1"
        authorUserId={null}
        contentMarkdown={"---\nowner: ops\n---\n# 测试文档\n\n正文"}
        relativePath="notes/test.md"
        libraryName="demo"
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
    </QueryClientProvider>
  );
}

describe("DocumentInspector (M37 Step 0 pure split; M41 Tabs 组版)", () => {
  afterEach(() => {
    cleanup();
  });

  it("defaults to the 属性 tab with frontmatter, path row, and domains; hides references until the tab opens", async () => {
    setupDomShims();
    render(<InspectorHarness />);

    expect(screen.getByTestId("side-panel")).toBeTruthy();
    expect(screen.getByTestId("document-inspector-tabs")).toBeTruthy();
    // 属性页（默认激活）：文档属性 + 原文路径行 + 所属知识域节
    expect(screen.getByTestId("document-frontmatter-section")).toBeTruthy();
    expect(screen.getByTestId("document-path-row")).toBeTruthy();
    expect(screen.getByTestId("document-resolved-domains")).toBeTruthy();
    expect(screen.getByText("ops")).toBeTruthy();
    // 引用页未激活时不挂载（引用查询按需触发）
    expect(screen.queryByTestId("doc-references-outgoing")).toBeNull();
  });

  it("mounts both reference directions only after switching to the 引用 tab", async () => {
    setupDomShims();
    const user = userEvent.setup();
    render(<InspectorHarness />);

    await user.click(screen.getByRole("tab", { name: "引用" }));

    expect(await screen.findByTestId("doc-references-outgoing")).toBeTruthy();
    expect(screen.getByTestId("doc-references-incoming")).toBeTruthy();
  });

  it("renders the 概念 tab with mentioned concepts section and AI discovery action", async () => {
    setupDomShims();
    const user = userEvent.setup();
    render(<InspectorHarness />);

    await user.click(screen.getByRole("tab", { name: "概念" }));

    expect(screen.getByTestId("document-mentioned-concepts")).toBeTruthy();
    expect(screen.getByTestId("action-ai-discover")).toBeTruthy();
  });
});
