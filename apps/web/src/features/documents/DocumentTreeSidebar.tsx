import { apiClient } from "@/lib/api-client";
import { ApiClientError } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import { CheckOutlined, MoreOutlined, StopOutlined } from "@ant-design/icons";
import type { DocumentSyncStatus, DocumentTreeNode } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Checkbox, Dropdown, Tree, Typography, theme } from "antd";
import type { DataNode } from "antd/es/tree";
import { useMemo } from "react";
import type { ReactNode } from "react";

export interface DocumentTreeSidebarProps {
  tree: DocumentTreeNode[];
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  driftedOnly: boolean;
  driftedCount: number;
  onToggleDriftedOnly: (next: boolean) => void;
  onSelectDocument: (documentId: string) => void;
  onSelectDir: (dirPath: string | null) => void;
}

/** DirectoryTree 节点（契约 07 §三.1：文档树使用原生 Tree.DirectoryTree）。 */
interface DocTreeDataNode extends DataNode {
  readonly kind: "dir" | "file";
  readonly docPath: string;
  readonly documentId?: string;
  readonly status?: DocumentSyncStatus;
  readonly blacklisted?: boolean;
  readonly blacklistRulePrefix?: string;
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
    ...(node.blacklisted ? { blacklisted: true } : {}),
    ...(node.blacklist_rule_prefix ? { blacklistRulePrefix: node.blacklist_rule_prefix } : {}),
    ...(node.children && node.children.length > 0 ? { children: toTreeData(node.children) } : {}),
  }));
}

function collectDirKeys(nodes: readonly DocTreeDataNode[], acc: string[]): string[] {
  for (const node of nodes) {
    if (node.kind === "dir") {
      acc.push(String(node.key));
      if (node.children) {
        collectDirKeys(node.children as DocTreeDataNode[], acc);
      }
    }
  }
  return acc;
}

function findFileKeyByDocumentId(
  nodes: readonly DocTreeDataNode[],
  documentId: string,
): string | null {
  for (const node of nodes) {
    if (node.kind === "file" && node.documentId === documentId) {
      return String(node.key);
    }
    if (node.children) {
      const found = findFileKeyByDocumentId(node.children as DocTreeDataNode[], documentId);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

export function DocumentTreeSidebar({
  tree,
  selectedDocumentId,
  selectedDirPath,
  driftedOnly,
  driftedCount,
  onToggleDriftedOnly,
  onSelectDocument,
  onSelectDir,
}: DocumentTreeSidebarProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const treeData = useMemo(() => toTreeData(tree), [tree]);
  // 树形状变化（同步/过滤）后重挂载以恢复「默认全部展开」
  const treeSignature = useMemo(() => collectDirKeys(treeData, []).join("|"), [treeData]);

  const blacklistMutation = useMutation({
    mutationKey: ["settings", "ignore-paths", "tree"],
    mutationFn: (input: { pathPrefix: string; add: boolean }) =>
      input.add
        ? apiClient.addIgnorePath({ source_root: "default", path_prefix: input.pathPrefix })
        : apiClient.removeIgnorePath({ source_root: "default", path_prefix: input.pathPrefix }),
    onSuccess: async (res, input) => {
      if (input.add) {
        toast.success(`目录已加入黑名单：${input.pathPrefix}`);
      } else if (res.restored_docs_count && res.restored_docs_count > 0) {
        toast.success(`已移出黑名单，恢复 ${res.restored_docs_count} 篇文档`);
      } else {
        toast.success(`已移出黑名单：${input.pathPrefix}`);
      }
      // 黑名单变更影响文档树与治理设置，同时失效（含 system status 与文档详情）
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "黑名单操作失败，请重试。");
    },
  });

  const buildDirMenu = (node: DocTreeDataNode) => {
    const isBlacklisted = Boolean(node.blacklisted);
    const targetPrefix = isBlacklisted ? (node.blacklistRulePrefix ?? node.docPath) : node.docPath;
    const isInherited = isBlacklisted && targetPrefix !== node.docPath;
    const menuKey = isBlacklisted ? "remove-blacklist" : "add-blacklist";
    const menuLabel = isBlacklisted
      ? isInherited
        ? `移出黑名单（${targetPrefix}）`
        : "移出黑名单"
      : "加入黑名单";
    return {
      items: [
        {
          key: menuKey,
          label: (
            <span data-testid={isBlacklisted ? "menu-remove-blacklist" : "menu-add-blacklist"}>
              {menuLabel}
            </span>
          ),
          icon: isBlacklisted ? (
            <CheckOutlined aria-hidden="true" />
          ) : (
            <StopOutlined aria-hidden="true" />
          ),
        },
      ],
      onClick: ({ domEvent }: { domEvent: { stopPropagation: () => void } }) => {
        domEvent.stopPropagation();
        blacklistMutation.mutate({ pathPrefix: targetPrefix, add: !isBlacklisted });
      },
    };
  };

  const titleRender = (node: DocTreeDataNode): ReactNode => {
    const label = String(node.title);
    const titleColor = node.blacklisted ? token.colorTextQuaternary : token.colorText;
    const title = (
      <Typography.Text
        className="max-w-full"
        delete={Boolean(node.blacklisted)}
        ellipsis={{ tooltip: label }}
        style={{ color: titleColor }}
      >
        {label}
      </Typography.Text>
    );

    if (node.kind === "file") {
      return (
        <span
          data-testid="doc-tree-file"
          data-doc-path={node.docPath}
          className="inline-flex max-w-[calc(100%-24px)] min-w-0 items-center gap-1.5 align-middle"
        >
          {title}
          {node.status === "drifted" ? (
            <Badge count="改" size="small" style={{ fontFamily: "inherit" }} />
          ) : null}
        </span>
      );
    }

    return (
      <span className="group inline-flex max-w-[calc(100%-24px)] min-w-0 items-center gap-1 align-middle">
        <span data-testid="doc-tree-dir" data-dir-path={node.docPath} className="min-w-0 flex-1">
          <Dropdown trigger={["contextMenu"]} menu={buildDirMenu(node)}>
            {title}
          </Dropdown>
        </span>
        <Dropdown trigger={["click"]} menu={buildDirMenu(node)}>
          <button
            type="button"
            aria-label={`目录操作：${label}`}
            data-testid={`dir-menu-${node.docPath}`}
            className="ml-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
            style={{ color: token.colorTextTertiary }}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreOutlined aria-hidden="true" />
          </button>
        </Dropdown>
      </span>
    );
  };

  const handleSelect = (info: {
    node: DocTreeDataNode;
    selectedNodes: DocTreeDataNode[];
  }): void => {
    const [node] = info.selectedNodes;
    if (!node) {
      return; // 点击已选中节点取消选中时保持现状
    }
    if (node.kind === "file" && node.documentId) {
      onSelectDocument(node.documentId);
      return;
    }
    if (node.kind === "dir") {
      onSelectDir(node.docPath);
    }
  };

  const selectedTreeKey = useMemo(() => {
    if (selectedDocumentId) {
      return findFileKeyByDocumentId(treeData, selectedDocumentId);
    }
    return selectedDirPath;
  }, [selectedDocumentId, selectedDirPath, treeData]);

  const allSelected = !selectedDocumentId && selectedDirPath === null;

  return (
    <div className="flex h-full flex-col justify-between gap-3 p-3">
      <div className="flex min-h-0 flex-1 flex-col space-y-3">
        <div className="px-1 py-0.5">
          <Checkbox
            checked={driftedOnly}
            onChange={(e) => onToggleDriftedOnly(e.target.checked)}
            data-testid="filter-drifted-only"
          >
            <Typography.Text type="secondary">
              仅看有改动
              <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                （{driftedCount}）
              </span>
            </Typography.Text>
          </Checkbox>
        </div>

        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-2"
          style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
        >
          <button
            type="button"
            onClick={() => onSelectDir(null)}
            style={{
              ...(allSelected
                ? { background: token.colorPrimaryBg, color: token.colorPrimary }
                : { background: "transparent", color: token.colorText }),
              padding: "8px 8px",
            }}
            className="w-full cursor-pointer rounded-[6px] text-left"
            data-testid="doc-tree-all"
          >
            全部文档
          </button>

          {tree.length === 0 ? (
            <p className="px-2 py-3" style={{ color: token.colorTextTertiary }}>
              暂无文档
            </p>
          ) : (
            <Tree.DirectoryTree
              key={treeSignature}
              blockNode
              treeData={treeData}
              defaultExpandAll
              selectedKeys={selectedTreeKey ? [selectedTreeKey] : []}
              onSelect={(_keys, info) => handleSelect(info as never)}
              titleRender={titleRender as never}
            />
          )}
        </div>
      </div>

      <div
        className="px-1 pt-2.5"
        style={{
          color: token.colorTextTertiary,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        已自动排除概念与系统结构目录
      </div>
    </div>
  );
}
