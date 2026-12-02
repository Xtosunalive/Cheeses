import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import {
  DownOutlined,
  FileTextOutlined,
  FolderOutlined,
  PlusOutlined,
  RightOutlined,
} from "@ant-design/icons";
import type { DocumentTreeNode } from "@cheeses/shared";
import { Checkbox } from "antd";
import { useState } from "react";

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
}: {
  node: DocumentTreeNode;
  depth: number;
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  onSelectDocument: (documentId: string) => void;
  onSelectDir: (dirPath: string | null) => void;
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
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className={cn(
            "flex w-full items-center gap-1.5 rounded-[6px] py-1.5 pr-2 t-13 transition-colors duration-150 ease-out cursor-pointer text-left border-0 bg-transparent",
            isDirSelected
              ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
              : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]",
          )}
        >
          {expanded ? (
            <DownOutlined className="text-[10px] shrink-0 text-[var(--text-muted)]" />
          ) : (
            <RightOutlined className="text-[10px] shrink-0 text-[var(--text-muted)]" />
          )}
          <FolderOutlined className="shrink-0 text-[var(--text-muted)]" />
          <span className="truncate">{node.name}</span>
        </button>

        {expanded && node.children && node.children.length > 0 ? (
          <div className="space-y-0.5 mt-0.5">
            {node.children.map((child) => (
              <TreeNodeItem
                key={child.path}
                node={child}
                depth={depth + 1}
                selectedDocumentId={selectedDocumentId}
                selectedDirPath={selectedDirPath}
                onSelectDocument={onSelectDocument}
                onSelectDir={onSelectDir}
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
      style={{ paddingLeft: `${depth * 14 + 22}px` }}
      data-testid="doc-tree-file"
      data-doc-path={node.path}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-[6px] py-1.5 pr-2 t-13 transition-colors duration-150 ease-out cursor-pointer text-left border-0 bg-transparent",
        isSelected
          ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
          : "text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]",
      )}
    >
      <span className="flex items-center gap-1.5 min-w-0">
        <FileTextOutlined className="shrink-0 text-[var(--text-muted)]" />
        <span className="truncate">{node.name}</span>
      </span>
      {isDrifted ? <Badge tone="amber">改</Badge> : null}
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
  return (
    <div className="flex h-full flex-col justify-between p-3 gap-3">
      <div className="space-y-3 min-h-0 flex-1 flex flex-col">
        <Button
          variant="primary"
          size="md"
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
            <span className="t-13 text-[var(--text-secondary)]">
              仅看有改动{" "}
              <span className="tabular-nums text-[var(--text-muted)]">({driftedCount})</span>
            </span>
          </Checkbox>
        </div>

        <div className="border-t-hairline pt-2 flex-1 min-h-0 overflow-y-auto space-y-0.5">
          <button
            type="button"
            onClick={() => onSelectDir(null)}
            className={cn(
              "flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 t-13 transition-colors duration-150 ease-out cursor-pointer text-left border-0 bg-transparent",
              !selectedDocumentId && selectedDirPath === null
                ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]",
            )}
            data-testid="doc-tree-all"
          >
            <span>全部活跃文档</span>
          </button>

          {tree.length === 0 ? (
            <p className="px-2 py-3 t-12 text-[var(--text-muted)]">暂无文档</p>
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
              />
            ))
          )}
        </div>
      </div>

      <div className="border-t-hairline pt-2.5 px-1 t-12 text-[var(--text-muted)]">
        已自动排除概念与系统结构目录
      </div>
    </div>
  );
}
