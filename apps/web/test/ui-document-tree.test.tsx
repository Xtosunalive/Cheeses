// @vitest-environment happy-dom
import { DocumentTreeSidebar } from "@/features/documents/DocumentTreeSidebar";
import { DocumentsView } from "@/features/documents/DocumentsView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentTreeNode, IgnorePathEntry } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocumentsTree,
  buildSettings,
  createInteractiveQueryClient,
  createStaticQueryClient,
  flushModalMotion,
  renderWithQueryClient,
  setupDomShims,
} from "./helpers/ui-test-utils";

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
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    listConcepts: vi.fn(),
    getDocumentsTree: vi.fn(),
    getSettings: vi.fn(),
    addIgnorePath: vi.fn(),
    removeIgnorePath: vi.fn(),
    updateWatcherEnabled: vi.fn(),
    getDocumentDetail: vi.fn(),
  },
}));

const ACTIVE_TREE: DocumentTreeNode[] = [
  {
    name: "notes",
    path: "notes",
    kind: "dir",
    children: [
      {
        name: "kafka.md",
        path: "notes/kafka.md",
        kind: "file",
        document_id: "doc-1",
        status: "drifted",
      },
    ],
  },
];

const EXCLUDED_PATHS: IgnorePathEntry[] = [
  { source_root: "default", path_prefix: "archive", added_at: "2026-12-03T08:00:00Z" },
];

function docItem(id: string, relativePath: string) {
  return {
    id,
    relative_path: relativePath,
    title: relativePath.split("/").pop() ?? relativePath,
    content_hash: "sha256:a",
    acknowledged_hash: "sha256:a",
    status: "synced" as const,
    source_root: "default",
    mount_status: "mounted" as const,
    excluded_by_blacklist: false,
    ingested_at: "2026-12-02T00:00:00Z",
    acknowledged_at: "2026-12-02T00:00:00Z",
    concepts_count: 1,
    pending_count: 0,
  };
}

describe("SPEC document tree & bottom excluded dirs collapse (ADR-043 / ADR-044 / 剧本 8 ②)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    // AC-R7-07 后 DocumentsView 会把 treeQuery 错误态渲染出来（不再静默回退空表），
    // 测试内未显式 seed 的后台重取必须返回合法载荷
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(
      buildDocumentsTree({ tree: ACTIVE_TREE, items: [docItem("doc-1", "notes/kafka.md")] }),
    );
    vi.mocked(apiClient.getSettings).mockReset();
    vi.mocked(apiClient.addIgnorePath).mockReset();
    vi.mocked(apiClient.removeIgnorePath).mockReset();
    vi.mocked(apiClient.getSettings).mockResolvedValue(
      buildSettings({ ignorePaths: EXCLUDED_PATHS }),
    );
    vi.mocked(apiClient.addIgnorePath).mockResolvedValue({
      ignore_paths: [...EXCLUDED_PATHS, { source_root: "default", path_prefix: "notes" }],
    });
    vi.mocked(apiClient.removeIgnorePath).mockResolvedValue({
      ignore_paths: [],
      restored_docs_count: 1,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("prunes stale excluded directories from tree/table (zero flash) and hides redundant 目录 column", () => {
    const client = createStaticQueryClient();
    const staleTreeWithExcluded: DocumentTreeNode[] = [
      ...ACTIVE_TREE,
      {
        name: "archive",
        path: "archive",
        kind: "dir",
        children: [
          {
            name: "old.md",
            path: "archive/old.md",
            kind: "file",
            document_id: "doc-old",
            status: "synced",
          },
        ],
      },
    ];
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false }),
      buildDocumentsTree({
        tree: staleTreeWithExcluded,
        items: [docItem("doc-1", "notes/kafka.md"), docItem("doc-old", "archive/old.md")],
      }),
    );
    client.setQueryData(queryKeys.settings, buildSettings({ ignorePaths: EXCLUDED_PATHS }));

    const html = renderWithQueryClient(
      client,
      <DocumentsView
        libraryName="demo-vault"
        onSelectDocument={() => undefined}
        onBackToOverview={() => undefined}
        onOpenCertifiedConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenInGraph={() => undefined}
      />,
    );

    expect(html).toContain("ant-splitter");
    expect(html).toContain("cheeses-doc-tree");
    expect(html).toContain('data-doc-path="notes/kafka.md"');
    // 即使缓存里短暂残留 archive，前端防御性剪枝也不允许它在活跃树或活跃表中闪现
    expect(html).not.toContain('data-dir-path="archive"');
    expect(html).not.toContain('data-doc-path="archive/old.md"');
    // 底部默认收起：标题带计数，未展开时不出现「取消排除」面板
    expect(html).toContain("已排除目录（1）");
    expect(html).not.toContain('data-testid="excluded-dirs-panel"');
    // 活跃汇总表不再显示「黑名单」列或冗余「目录」列
    expect(html).not.toContain("已拉黑");
    expect(html).not.toContain('data-testid="document-row-dir"');
  });

  it("supports excluding a directory via Dropdown menu and restoring via expanded bottom Collapse", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false }),
      buildDocumentsTree({ tree: ACTIVE_TREE, items: [docItem("doc-1", "notes/kafka.md")] }),
    );
    client.setQueryData(queryKeys.settings, buildSettings({ ignorePaths: EXCLUDED_PATHS }));

    render(
      <QueryClientProvider client={client}>
        <DocumentsView
          libraryName="demo-vault"
          onSelectDocument={() => undefined}
          onBackToOverview={() => undefined}
          onOpenCertifiedConcept={() => undefined}
          onOpenPendingConcept={() => undefined}
          onOpenInGraph={() => undefined}
        />
      </QueryClientProvider>,
    );

    // 1. 菜单「排除此目录」触发 addIgnorePath
    await user.click(await screen.findByTestId("dir-menu-notes"));
    await user.click(await screen.findByTestId("menu-exclude-dir"));

    await waitFor(() => expect(apiClient.addIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.addIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "notes",
    });

    // 2. 展开底部「已排除目录」折叠区 → 看到系统自动排除说明 + 人工排除项「取消排除」
    await user.click(await screen.findByTestId("excluded-dirs-header"));
    const panel = await screen.findByTestId("excluded-dirs-panel");
    expect(panel.textContent).toContain("archive");
    expect(panel.textContent).toContain("已自动排除概念与系统结构目录");

    await user.click(await screen.findByTestId("restore-excluded-archive"));
    await waitFor(() => expect(apiClient.removeIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.removeIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "archive",
    });
  });

  it("supports native HTML5 dragStart -> dragOver -> drop from directory row onto excluded-dirs dropzone", async () => {
    const client = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={client}>
        <DocumentTreeSidebar
          tree={ACTIVE_TREE}
          excludedPaths={[]}
          selectedDirPath={null}
          driftedOnly={false}
          driftedCount={1}
          onToggleDriftedOnly={() => undefined}
          onSelectDocument={() => undefined}
          onSelectDir={() => undefined}
        />
      </QueryClientProvider>,
    );

    const dirRow = screen.getByTestId("doc-tree-dir");
    const dropzone = screen.getByTestId("excluded-dirs-dropzone");
    const store = new Map<string, string>();
    const dataTransfer = {
      effectAllowed: "uninitialized",
      dropEffect: "none",
      types: [] as string[],
      setData: (mime: string, value: string) => {
        store.set(mime, value);
        if (!dataTransfer.types.includes(mime)) dataTransfer.types.push(mime);
      },
      getData: (mime: string) => store.get(mime) ?? "",
    };

    const dragStartEv = createEvent.dragStart(dirRow);
    Object.defineProperty(dragStartEv, "dataTransfer", { value: dataTransfer });
    fireEvent(dirRow, dragStartEv);
    expect(dataTransfer.effectAllowed).toBe("move");
    expect(store.get("application/x-cheeses-dir")).toBe("notes");
    expect(store.get("text/plain")).toBe("notes");

    const dragOverEv = createEvent.dragOver(dropzone);
    Object.defineProperty(dragOverEv, "dataTransfer", { value: dataTransfer });
    fireEvent(dropzone, dragOverEv);
    expect(dataTransfer.dropEffect).toBe("move");

    const dropEv = createEvent.drop(dropzone);
    Object.defineProperty(dropEv, "dataTransfer", { value: dataTransfer });
    fireEvent(dropzone, dropEv);

    await waitFor(() => expect(apiClient.addIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.addIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "notes",
    });
  });

  it("supports collapsing/expanding the tree panel, tree dir selection, and subtle amber drift dot", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false }),
      buildDocumentsTree({ tree: ACTIVE_TREE, items: [docItem("doc-1", "notes/kafka.md")] }),
    );
    client.setQueryData(queryKeys.settings, buildSettings({ ignorePaths: [] }));

    render(
      <QueryClientProvider client={client}>
        <DocumentsView
          libraryName="demo-vault"
          onSelectDocument={() => undefined}
          onBackToOverview={() => undefined}
          onOpenCertifiedConcept={() => undefined}
          onOpenPendingConcept={() => undefined}
          onOpenInGraph={() => undefined}
        />
      </QueryClientProvider>,
    );

    // 面板支持一键折叠为 32px 窄条并展开
    await user.click(await screen.findByTestId("doc-tree-collapse-btn"));
    expect(screen.queryByTestId("cheeses-doc-tree")).toBeNull();
    await user.click(await screen.findByTestId("doc-tree-expand-btn"));
    expect(await screen.findByTestId("cheeses-doc-tree")).not.toBeNull();

    // 树选中目录 → 右侧筛选标签同步显示
    await user.click(await screen.findByTestId("doc-tree-dir"));
    await waitFor(() => {
      expect(screen.getByTestId("dir-filter-tag").textContent).toContain("目录：notes");
    });

    cleanup();

    const { container } = render(
      <QueryClientProvider client={createStaticQueryClient()}>
        <DocumentTreeSidebar
          tree={ACTIVE_TREE}
          excludedPaths={[]}
          selectedDocumentId="doc-1"
          selectedDirPath={null}
          driftedOnly={false}
          driftedCount={1}
          onToggleDriftedOnly={() => undefined}
          onSelectDocument={() => undefined}
          onSelectDir={() => undefined}
        />
      </QueryClientProvider>,
    );

    const fileNode = container.querySelector(
      '[data-testid="doc-tree-file"][data-doc-path="notes/kafka.md"]',
    );
    expect(fileNode).not.toBeNull();
    expect(fileNode?.getAttribute("data-selected")).toBe("true");
    expect(fileNode?.querySelector('[data-testid="doc-tree-drifted-dot"]')).not.toBeNull();
    expect(fileNode?.querySelector(".ant-badge")).toBeNull();
  });
});
