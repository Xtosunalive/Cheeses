import { PlusOutlined } from "@ant-design/icons";
import type { DocumentSyncStatus, DocumentTreeNode } from "@cheeses/shared";
import { Badge, Button, Checkbox, Tree, theme } from "antd";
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
  onOpenRegisterDialog: () => void;
}

/** DirectoryTree 节点（契约 07 §三.1：文档树使用原生 Tree.DirectoryTree）。 */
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
    ...(node.document_id ? { documentId: node.document_id } : {}),
    ...(node.status ? { status: node.status } : {}),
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

// 目录树正文：14px / 500 / colorText，行高 36px（inline-flex 不与 antd 行内图标断行）
const NODE_TEXT_STYLE = {
  fontSize: 14,
  fontWeight: 500,
  display: "inline-flex",
  alignItems: "center",
  verticalAlign: "middle",
  height: 36,
} as const;

export function DocumentTreeSidebar({
  tree,
  selectedDocumentId,
  selectedDirPath,
  driftedOnly,
  driftedCount,
  onToggleDriftedOnly,
  onSelectDocument,
  onSelectDir,
  onOpenRegisterDialog,
}: DocumentTreeSidebarProps) {
  const { token } = theme.useToken();
  const treeData = useMemo(() => toTreeData(tree), [tree]);
  // 树形状变化（扫描/过滤）后重挂载以恢复「默认全部展开」
  const treeSignature = useMemo(() => collectDirKeys(treeData, []).join("|"), [treeData]);

  const titleRender = (node: DocTreeDataNode): ReactNode => {
    const label = String(node.title);
    if (node.kind === "file") {
      const isDrifted = node.status === "drifted";
      return (
        <span
          data-testid="doc-tree-file"
          data-doc-path={node.docPath}
          className="min-w-0 items-center gap-1.5"
          style={{ ...NODE_TEXT_STYLE, color: token.colorText }}
        >
          <span className="truncate">{label}</span>
          {isDrifted ? <Badge count="改" size="small" style={{ fontFamily: "inherit" }} /> : null}
        </span>
      );
    }
    return (
      <span className="truncate" style={{ ...NODE_TEXT_STYLE, color: token.colorText }}>
        {label}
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

  const allSelected = !selectedDocumentId && selectedDirPath === null;

  return (
    <div className="flex h-full flex-col justify-between gap-3 p-3">
      <div className="flex min-h-0 flex-1 flex-col space-y-3">
        <Button
          type="primary"
          icon={<PlusOutlined />}
          className="w-full"
          onClick={onOpenRegisterDialog}
          data-testid="btn-register-document"
        >
          导入笔记
        </Button>

        <div className="px-1 py-0.5">
          <Checkbox
            checked={driftedOnly}
            onChange={(e) => onToggleDriftedOnly(e.target.checked)}
            data-testid="filter-drifted-only"
          >
            <span className="t-14" style={{ color: token.colorTextSecondary }}>
              仅看有改动
              <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                （{driftedCount}）
              </span>
            </span>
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
              ...NODE_TEXT_STYLE,
              padding: "8px 8px",
            }}
            className="w-full cursor-pointer rounded-[6px] text-left"
            data-testid="doc-tree-all"
          >
            全部活跃文档
          </button>

          {tree.length === 0 ? (
            <p className="t-12 px-2 py-3" style={{ color: token.colorTextTertiary }}>
              暂无文档
            </p>
          ) : (
            <Tree.DirectoryTree
              key={treeSignature}
              blockNode
              treeData={treeData}
              defaultExpandAll
              selectedKeys={
                (selectedDocumentId ?? selectedDirPath)
                  ? [selectedDocumentId ?? selectedDirPath!]
                  : []
              }
              onSelect={(_keys, info) => handleSelect(info as never)}
              titleRender={titleRender as never}
            />
          )}
        </div>
      </div>

      <div
        className="t-12 px-1 pt-2.5"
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
