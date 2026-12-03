import {
  DownOutlined,
  FileTextOutlined,
  FolderOutlined,
  PlusOutlined,
  RightOutlined,
} from "@ant-design/icons";
import type { DocumentTreeNode } from "@cheeses/shared";
import { Badge, Button, Checkbox, theme } from "antd";
import { useState } from "react";
import type { CSSProperties } from "react";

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

function TreeNodeItem({
  node,
  depth,
  selectedDocumentId,
  selectedDirPath,
  onSelectDocument,
  onSelectDir,
  selectedStyle,
  defaultStyle,
  mutedStyle,
}: {
  node: DocumentTreeNode;
  depth: number;
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  onSelectDocument: (documentId: string) => void;
  onSelectDir: (dirPath: string | null) => void;
  selectedStyle: CSSProperties;
  defaultStyle: CSSProperties;
  mutedStyle: CSSProperties;
}) {
  const [expanded, setExpanded] = useState(true);

  if (node.kind === "dir") {
    const isDirSelected = !selectedDocumentId && selectedDirPath === node.path;
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            setExpanded((prev) => !prev);
            onSelectDir(node.path);
          }}
          style={{
            paddingLeft: `${depth * 14 + 8}px`,
            ...(isDirSelected ? selectedStyle : defaultStyle),
          }}
          className="t-12 flex w-full cursor-pointer items-center gap-1.5 rounded-[6px] py-1.5 pr-2 text-left"
        >
          {expanded ? (
            <DownOutlined className="shrink-0 text-[10px]" style={mutedStyle} aria-hidden="true" />
          ) : (
            <RightOutlined className="shrink-0 text-[10px]" style={mutedStyle} aria-hidden="true" />
          )}
          <FolderOutlined className="shrink-0" style={mutedStyle} aria-hidden="true" />
          <span className="truncate">{node.name}</span>
        </button>

        {expanded && node.children && node.children.length > 0 ? (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map((child) => (
              <TreeNodeItem
                key={child.path}
                node={child}
                depth={depth + 1}
                selectedDocumentId={selectedDocumentId}
                selectedDirPath={selectedDirPath}
                onSelectDocument={onSelectDocument}
                onSelectDir={onSelectDir}
                selectedStyle={selectedStyle}
                defaultStyle={defaultStyle}
                mutedStyle={mutedStyle}
              />
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const isSelected = Boolean(node.document_id && node.document_id === selectedDocumentId);
  const isDrifted = node.status === "drifted";

  return (
    <button
      type="button"
      onClick={() => {
        if (node.document_id) {
          onSelectDocument(node.document_id);
        }
      }}
      style={{
        paddingLeft: `${depth * 14 + 22}px`,
        ...(isSelected ? selectedStyle : defaultStyle),
      }}
      className="t-12 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] py-1.5 pr-2 text-left"
      data-testid="doc-tree-file"
      data-doc-path={node.path}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <FileTextOutlined className="shrink-0" style={mutedStyle} aria-hidden="true" />
        <span className="truncate">{node.name}</span>
      </span>
      {isDrifted ? <Badge count="改" size="small" style={{ fontFamily: "inherit" }} /> : null}
    </button>
  );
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
  onOpenRegisterDialog,
}: DocumentTreeSidebarProps) {
  const { token } = theme.useToken();

  const selectedStyle: CSSProperties = {
    background: token.colorPrimaryBg,
    color: token.colorPrimary,
    fontWeight: 500,
  };
  const defaultStyle: CSSProperties = {
    background: "transparent",
    color: token.colorTextSecondary,
  };
  const mutedStyle: CSSProperties = { color: token.colorTextTertiary };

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
              <span className="tabular-nums" style={mutedStyle}>
                （{driftedCount}）
              </span>
            </span>
          </Checkbox>
        </div>

        <div
          className="flex min-h-0 flex-1 flex-col space-y-0.5 overflow-y-auto pt-2"
          style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
        >
          <button
            type="button"
            onClick={() => onSelectDir(null)}
            style={
              !selectedDocumentId && selectedDirPath === null
                ? { ...selectedStyle, paddingLeft: 8 }
                : { ...defaultStyle, paddingLeft: 8 }
            }
            className="t-12 flex w-full cursor-pointer items-center gap-1.5 rounded-[6px] py-1.5 pr-2 text-left"
            data-testid="doc-tree-all"
          >
            <span>全部活跃文档</span>
          </button>

          {tree.length === 0 ? (
            <p className="t-12 px-2 py-3" style={mutedStyle}>
              暂无文档
            </p>
          ) : (
            tree.map((node) => (
              <TreeNodeItem
                key={node.path}
                node={node}
                depth={0}
                selectedDocumentId={selectedDocumentId}
                selectedDirPath={selectedDirPath}
                onSelectDocument={onSelectDocument}
                onSelectDir={onSelectDir}
                selectedStyle={selectedStyle}
                defaultStyle={defaultStyle}
                mutedStyle={mutedStyle}
              />
            ))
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
