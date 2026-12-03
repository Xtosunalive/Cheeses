import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import { MoreOutlined, StopOutlined } from "@ant-design/icons";
import type { DocumentSyncStatus, DocumentTreeNode, IgnorePathEntry } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Checkbox, Dropdown, Empty, Tree, Typography, theme } from "antd";
import type { DataNode } from "antd/es/tree";
import { type ReactNode, useMemo, useState } from "react";
import { DRAG_DIR_MIME, ExcludedDirsCollapse } from "./ExcludedDirsCollapse";

export interface DocumentTreeSidebarProps {
  tree: DocumentTreeNode[];
  excludedPaths: IgnorePathEntry[];
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  driftedOnly: boolean;
  driftedCount: number;
  onToggleDriftedOnly: (next: boolean) => void;
  onSelectDocument: (documentId: string) => void;
  onSelectDir: (dirPath: string | null) => void;
  onDirExcluded?: (excludedPrefix: string) => void;
}

interface DocTreeDataNode extends DataNode {
  readonly kind: "dir" | "file";
  readonly docPath: string;
  readonly documentId?: string;
  readonly status?: DocumentSyncStatus;
}

function toTreeData(nodes: readonly DocumentTreeNode[]): DocTreeDataNode[] {
  return nodes.map((node) => ({
    key: node.path,
    kind: node.kind,
    docPath: node.path,
    title: node.name,
    isLeaf: node.kind === "file",
    ...(node.document_id ? { documentId: node.document_id } : {}),
    ...(node.status ? { status: node.status } : {}),
    ...(node.children && node.children.length > 0 ? { children: toTreeData(node.children) } : {}),
  }));
}

function collectDirKeys(nodes: readonly DocTreeDataNode[], acc: string[]): string[] {
  for (const node of nodes) {
    if (node.kind === "dir") {
      acc.push(String(node.key));
      if (node.children) collectDirKeys(node.children as DocTreeDataNode[], acc);
    }
  }
  return acc;
}

function findFileKeyByDocumentId(
  nodes: readonly DocTreeDataNode[],
  documentId: string,
): string | null {
  for (const node of nodes) {
    if (node.kind === "file" && node.documentId === documentId) return String(node.key);
    if (node.children) {
      const found = findFileKeyByDocumentId(node.children as DocTreeDataNode[], documentId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 文档库左侧目录树（ADR-043 / ADR-044）：
 * - 100% 复用 AntD 6 原生 Tree.DirectoryTree（原生 draggable 仅允许目录拖拽至底部排除，
 *   allowDrop={() => false} 禁用树内放置指示线防误导）；
 * - 右键菜单与轻量原生 Button 菜单「排除此目录」作为拖拽兜底；
 * - 底部挂载 ExcludedDirsCollapse（默认收起「已排除目录」折叠区）。
 */
export function DocumentTreeSidebar({
  tree,
  excludedPaths,
  selectedDocumentId,
  selectedDirPath,
  driftedOnly,
  driftedCount,
  onToggleDriftedOnly,
  onSelectDocument,
  onSelectDir,
  onDirExcluded,
}: DocumentTreeSidebarProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [draggingDirPath, setDraggingDirPath] = useState<string | null>(null);

  const treeData = useMemo(() => toTreeData(tree), [tree]);
  const treeSignature = useMemo(() => collectDirKeys(treeData, []).join("|"), [treeData]);

  const excludeMutation = useMutation({
    mutationKey: ["settings", "ignore-paths", "add"],
    mutationFn: (pathPrefix: string) =>
      apiClient.addIgnorePath({ source_root: "default", path_prefix: pathPrefix }),
    onSuccess: async (_res, pathPrefix) => {
      onDirExcluded?.(pathPrefix);
      toast.success(`已排除目录：${pathPrefix}`);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "排除目录失败，请重试。");
    },
  });

  const triggerExclude = (dirPath: string) => {
    if (excludeMutation.isPending) return;
    excludeMutation.mutate(dirPath);
  };

  const buildDirMenu = (node: DocTreeDataNode) => ({
    items: [
      {
        key: "exclude-dir",
        disabled: excludeMutation.isPending,
        label: <span data-testid="menu-exclude-dir">排除此目录</span>,
        icon: <StopOutlined aria-hidden="true" />,
      },
    ],
    onClick: ({ domEvent }: { domEvent: { stopPropagation: () => void } }) => {
      domEvent.stopPropagation();
      triggerExclude(node.docPath);
    },
  });

  const titleRender = (node: DocTreeDataNode): ReactNode => {
    const label = String(node.title);
    const title = (
      <Typography.Text className="block max-w-full" ellipsis={{ tooltip: label }}>
        {label}
      </Typography.Text>
    );

    if (node.kind === "file") {
      return (
        <span
          data-testid="doc-tree-file"
          data-doc-path={node.docPath}
          className="flex min-w-0 items-center gap-1.5"
        >
          <span className="min-w-0 flex-1">{title}</span>
          {node.status === "drifted" ? (
            <Badge count="改" size="small" style={{ fontFamily: "inherit" }} />
          ) : null}
        </span>
      );
    }

    return (
      <Dropdown trigger={["contextMenu"]} menu={buildDirMenu(node)}>
        <span className="group flex min-w-0 items-center gap-1">
          <span data-testid="doc-tree-dir" data-dir-path={node.docPath} className="min-w-0 flex-1">
            {title}
          </span>
          <Dropdown trigger={["click"]} menu={buildDirMenu(node)}>
            <Button
              type="text"
              size="small"
              icon={<MoreOutlined aria-hidden="true" />}
              aria-label={`目录操作：${label}`}
              data-testid={`dir-menu-${node.docPath}`}
              className="h-6! w-6! shrink-0 p-0! opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
              onClick={(event) => event.stopPropagation()}
            />
          </Dropdown>
        </span>
      </Dropdown>
    );
  };

  const handleSelect = (info: {
    node: DocTreeDataNode;
    selectedNodes: DocTreeDataNode[];
  }): void => {
    const [node] = info.selectedNodes;
    if (!node) return;
    if (node.kind === "file" && node.documentId) {
      onSelectDocument(node.documentId);
      return;
    }
    if (node.kind === "dir") onSelectDir(node.docPath);
  };

  const selectedTreeKey = useMemo(() => {
    if (selectedDocumentId) return findFileKeyByDocumentId(treeData, selectedDocumentId);
    return selectedDirPath;
  }, [selectedDocumentId, selectedDirPath, treeData]);

  const allSelected = !selectedDocumentId && selectedDirPath === null;

  return (
    <div
      className="flex h-full min-w-0 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
    >
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Button
          type={allSelected ? "link" : "text"}
          size="small"
          className="px-1!"
          onClick={() => onSelectDir(null)}
          data-testid="doc-tree-all"
        >
          全部文档
        </Button>
        <Checkbox
          checked={driftedOnly}
          onChange={(e) => onToggleDriftedOnly(e.target.checked)}
          data-testid="filter-drifted-only"
        >
          <Typography.Text type="secondary">仅看有改动（{driftedCount}）</Typography.Text>
        </Checkbox>
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2">
        {tree.length === 0 ? (
          <div className="py-8">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无活跃文档" />
          </div>
        ) : (
          <Tree.DirectoryTree
            key={treeSignature}
            className="cheeses-doc-tree"
            blockNode
            treeData={treeData}
            defaultExpandAll
            allowDrop={() => false}
            draggable={{
              icon: false,
              nodeDraggable: (node) => (node as DocTreeDataNode).kind === "dir",
            }}
            onDragStart={({ event, node }) => {
              const target = node as DocTreeDataNode;
              if (target.kind !== "dir") return;
              setDraggingDirPath(target.docPath);
              event.dataTransfer?.setData(DRAG_DIR_MIME, target.docPath);
            }}
            onDragEnd={() => setDraggingDirPath(null)}
            selectedKeys={selectedTreeKey ? [selectedTreeKey] : []}
            onSelect={(_keys, info) => handleSelect(info as never)}
            titleRender={titleRender as never}
          />
        )}
      </div>

      <ExcludedDirsCollapse
        excludedPaths={excludedPaths}
        draggingDirPath={draggingDirPath}
        onExcludeDroppedDir={triggerExclude}
        onDragReset={() => setDraggingDirPath(null)}
      />
    </div>
  );
}
