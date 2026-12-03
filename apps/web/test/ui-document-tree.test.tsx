// @vitest-environment happy-dom
import { DocumentTreeSidebar } from "@/features/documents/DocumentTreeSidebar";
import { DocumentsView } from "@/features/documents/DocumentsView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentTreeNode } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocumentsTree,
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

const TREE: DocumentTreeNode[] = [
  {
    name: "archive",
    path: "archive",
    kind: "dir",
    blacklisted: true,
    children: [
      {
        name: "旧笔记.md",
        path: "archive/旧笔记.md",
        kind: "file",
        document_id: "doc-arch",
        status: "synced",
        blacklisted: true,
      },
    ],
  },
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

function docItem(id: string, relativePath: string, overrides?: { excluded?: boolean }) {
  return {
    id,
    relative_path: relativePath,
    title: relativePath.split("/").pop() ?? relativePath,
    content_hash: "sha256:a",
    acknowledged_hash: "sha256:a",
    status: "synced" as const,
    source_root: "default",
    mount_status: "mounted" as const,
    excluded_by_blacklist: overrides?.excluded ?? false,
    ingested_at: "2026-12-02T00:00:00Z",
    acknowledged_at: "2026-12-02T00:00:00Z",
    concepts_count: 1,
    pending_count: 0,
  };
}

describe("SPEC document tree with blacklisted dirs (剧本 8 ②：三层树 + 黑名单置灰)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.addIgnorePath).mockReset();
    vi.mocked(apiClient.removeIgnorePath).mockReset();
    vi.mocked(apiClient.removeIgnorePath).mockResolvedValue({
      ignore_paths: [],
      restored_docs_count: 2,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("static render keeps blacklisted dirs visible (greyed + strikethrough) with per-dir Dropdown affordance and drifted badge", () => {
    const client = createStaticQueryClient();
    client.setQueryData(queryKeys.documentsTree({}), buildDocumentsTree({ tree: TREE }));

    const html = renderWithQueryClient(
      client,
      <DocumentTreeSidebar
        tree={TREE}
        selectedDirPath={null}
        driftedOnly={false}
        driftedCount={1}
        onToggleDriftedOnly={() => undefined}
        onSelectDocument={() => undefined}
        onSelectDir={() => undefined}
      />,
    );

    // 常驻 include_blacklisted：拉黑目录仍在树中且置灰（删除线 + 4 阶对比色投影）
    expect(html).toContain('data-dir-path="archive"');
    expect(html).toContain("<del>archive</del>");
    expect(html).toContain("<del>旧笔记.md</del>");
    // 目录 Dropdown 触发器（悬停 … 按钮）与右键菜单都挂载
    expect(html).toContain('data-testid="dir-menu-archive"');
    expect(html).toContain("dir-menu-notes");
    // drifted 徽标保留
    expect(html).toContain('data-doc-path="notes/kafka.md"');
    expect(html).toContain("改");
  });

  it("DocumentsView renders Splitter layout and consumes the tree endpoint items, exposing blacklist column tags", () => {
    const client = createStaticQueryClient();
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false, include_blacklisted: true }),
      buildDocumentsTree({
        tree: TREE,
        items: [
          docItem("doc-arch", "archive/旧笔记.md", { excluded: true }),
          docItem("doc-1", "notes/kafka.md"),
        ],
      }),
    );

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

    // Splitter 取代文档视图的 BackPanelLayout
    expect(html).toContain("ant-splitter");
    expect(html).not.toContain('data-testid="back-panel-collapse"');
    // 汇总表消费 tree.items：黑名单列投影 + 目录列
    expect(html).toContain("已拉黑");
    expect(html).toContain('data-testid="document-row-dir"');
    expect(html).toContain("notes");
  });

  it("dir Dropdown menu triggers 移出黑名单 and invalidates queries; add path posts the prefix", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false, include_blacklisted: true }),
      buildDocumentsTree({ tree: TREE }),
    );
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

    const dirMenuButton = await screen.findByTestId("dir-menu-archive");
    await user.click(dirMenuButton);

    // 拉黑目录菜单显示互斥项「移出黑名单」
    const removeItem = await screen.findByTestId("menu-remove-blacklist");
    await user.click(removeItem);

    await waitFor(() => expect(apiClient.removeIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.removeIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "archive",
    });

    // 查询被失效：documents 树查询进入 refetch
    await waitFor(() => {
      expect(apiClient.getDocumentsTree).toHaveBeenCalled();
    });
  });

  it("un-blacklisted dir menu shows 加入黑名单 and posts the dir prefix", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    const plainTree: DocumentTreeNode[] = [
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
            status: "synced",
          },
        ],
      },
    ];
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false, include_blacklisted: true }),
      buildDocumentsTree({ tree: plainTree }),
    );
    vi.mocked(apiClient.addIgnorePath).mockResolvedValue({
      ignore_paths: [{ source_root: "default", path_prefix: "notes" }],
    });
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

    await user.click(await screen.findByTestId("dir-menu-notes"));
    await user.click(await screen.findByTestId("menu-add-blacklist"));

    await waitFor(() => expect(apiClient.addIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.addIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "notes",
    });
  });

  it("table 目录列 click selects the dir in the tree (双向同步)", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false, include_blacklisted: true }),
      buildDocumentsTree({
        tree: TREE,
        items: [docItem("doc-1", "notes/kafka.md")],
      }),
    );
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

    const dirCell = await screen.findByTestId("document-row-dir");
    await user.click(dirCell);

    // 点击目录列后出现可清除的目录筛选条
    await waitFor(() => {
      expect(screen.getByTestId("dir-filter-tag").textContent).toContain("目录：notes");
    });
  });

  it("highlights the matching file node in Tree.DirectoryTree when selectedDocumentId is provided", () => {
    const client = createStaticQueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <DocumentTreeSidebar
          tree={TREE}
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
    const treeNodeWrapper = fileNode?.closest(".ant-tree-treenode");
    expect(treeNodeWrapper?.className).toContain("ant-tree-treenode-selected");
    // 文件节点必须声明 isLeaf: true，以渲染原生文件图标而非文件夹图标
    expect(treeNodeWrapper?.querySelector(".anticon-file")).not.toBeNull();
  });

  it("removes the parent blacklist_rule_prefix instead of nested child path to avoid 404 (P1 #4)", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    const nestedTree: DocumentTreeNode[] = [
      {
        name: "archive",
        path: "archive",
        kind: "dir",
        blacklisted: true,
        blacklist_rule_prefix: "archive",
        children: [
          {
            name: "sub",
            path: "archive/sub",
            kind: "dir",
            blacklisted: true,
            blacklist_rule_prefix: "archive",
            children: [
              {
                name: "deep.md",
                path: "archive/sub/deep.md",
                kind: "file",
                document_id: "doc-deep",
                status: "synced",
                blacklisted: true,
              },
            ],
          },
        ],
      },
    ];
    client.setQueryData(
      queryKeys.documentsTree({ dir_path: null, drifted_only: false, include_blacklisted: true }),
      buildDocumentsTree({ tree: nestedTree }),
    );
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

    await user.click(await screen.findByTestId("dir-menu-archive/sub"));
    const removeItem = await screen.findByTestId("menu-remove-blacklist");
    expect(removeItem.textContent).toContain("archive");
    await user.click(removeItem);

    await waitFor(() => expect(apiClient.removeIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.removeIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "archive",
    });
  });
});
