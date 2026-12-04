import {
  CaretDownOutlined,
  CaretRightOutlined,
  ExportOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  FolderOutlined,
} from "@ant-design/icons";
import type { DocumentTreeNode } from "@cheeses/shared";
import { Button, Checkbox, Empty, Tag, Tooltip, Typography, theme } from "antd";
import { useMemo, useState } from "react";

/**
 * 知识域关联文档/目录选择器（ADR-056）：
 * 复用文档库 1:1 紧凑 `DataTree` 视觉骨架（min-h-9、12px/层缩进、整行省略不截断），
 * 限定高度独立滚动并支持复选框半选态 + 跳转打开文档库原文。
 */

export interface ZoneDocTreePickerProps {
  tree: readonly DocumentTreeNode[];
  linkedDocIds: readonly string[];
  linkedDirPrefixes: readonly string[];
  onChange: (next: { linkedDocIds: string[]; linkedDirPrefixes: string[] }) => void;
  onOpenDocument?: (documentId: string) => void;
}

function isUnderDir(targetPath: string, dirPrefix: string): boolean {
  return targetPath === dirPrefix || targetPath.startsWith(`${dirPrefix}/`);
}

function collectDescendantDocIds(node: DocumentTreeNode): string[] {
  if (node.kind === "file") {
    return node.document_id ? [node.document_id] : [];
  }
  const out: string[] = [];
  for (const child of node.children ?? []) {
    out.push(...collectDescendantDocIds(child));
  }
  return out;
}

/** 展开祖先目录前缀以排除单个目标路径，保留同级其余目录/文件，避免半选拆包丢项。 */
function subtractPathFromDir(
  nodes: readonly DocumentTreeNode[],
  coveredDirPrefix: string,
  excludePath: string,
  outDirs: Set<string>,
  outDocs: Set<string>,
): void {
  const walk = (list: readonly DocumentTreeNode[], insideCovered: boolean) => {
    for (const node of list) {
      const nowCovered = insideCovered || (node.kind === "dir" && node.path === coveredDirPrefix);
      if (node.path === excludePath) {
        continue;
      }
      if (node.kind === "dir") {
        if (nowCovered && !isUnderDir(excludePath, node.path)) {
          outDirs.add(node.path);
          continue;
        }
        if (node.children) {
          walk(node.children, nowCovered);
        }
      } else if (nowCovered && node.document_id) {
        outDocs.add(node.document_id);
      }
    }
  };
  walk(nodes, false);
}

function buildEffectiveSelectedDocIds(
  nodes: readonly DocumentTreeNode[],
  docSet: ReadonlySet<string>,
  dirSet: ReadonlySet<string>,
): Set<string> {
  const selected = new Set<string>();
  const walk = (list: readonly DocumentTreeNode[], ancestorSelected: boolean) => {
    for (const node of list) {
      if (node.kind === "dir") {
        const isDirSelected = ancestorSelected || dirSet.has(node.path);
        if (node.children) walk(node.children, isDirSelected);
      } else if (node.document_id && (ancestorSelected || docSet.has(node.document_id))) {
        selected.add(node.document_id);
      }
    }
  };
  walk(nodes, false);
  return selected;
}

export function ZoneDocTreePicker({
  tree,
  linkedDocIds,
  linkedDirPrefixes,
  onChange,
  onOpenDocument,
}: ZoneDocTreePickerProps) {
  const { token } = theme.useToken();
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  const docSet = useMemo(() => new Set(linkedDocIds), [linkedDocIds]);
  const dirSet = useMemo(() => new Set(linkedDirPrefixes), [linkedDirPrefixes]);
  const effectiveDocIds = useMemo(
    () => buildEffectiveSelectedDocIds(tree, docSet, dirSet),
    [tree, docSet, dirSet],
  );

  const toggleDirOpen = (dirPath: string) => {
    setOpenDirs((prev) => ({ ...prev, [dirPath]: !(prev[dirPath] ?? false) }));
  };

  const handleToggleDir = (node: DocumentTreeNode, nextChecked: boolean) => {
    const nextDirs = new Set(linkedDirPrefixes);
    const nextDocs = new Set(linkedDocIds);
    const descendants = new Set(collectDescendantDocIds(node));

    if (nextChecked) {
      for (const existingDir of [...nextDirs]) {
        if (isUnderDir(existingDir, node.path)) {
          nextDirs.delete(existingDir);
        }
      }
      for (const id of descendants) {
        nextDocs.delete(id);
      }
      nextDirs.add(node.path);
    } else {
      const coveringAncestor = [...nextDirs].find(
        (prefix) => prefix !== node.path && isUnderDir(node.path, prefix),
      );
      if (coveringAncestor) {
        nextDirs.delete(coveringAncestor);
        subtractPathFromDir(tree, coveringAncestor, node.path, nextDirs, nextDocs);
      }
      for (const existingDir of [...nextDirs]) {
        if (isUnderDir(existingDir, node.path)) {
          nextDirs.delete(existingDir);
        }
      }
      for (const id of descendants) {
        nextDocs.delete(id);
      }
    }

    onChange({
      linkedDocIds: [...nextDocs],
      linkedDirPrefixes: [...nextDirs],
    });
  };

  const handleToggleFile = (node: DocumentTreeNode, nextChecked: boolean) => {
    if (!node.document_id) return;
    const nextDirs = new Set(linkedDirPrefixes);
    const nextDocs = new Set(linkedDocIds);

    if (nextChecked) {
      nextDocs.add(node.document_id);
    } else {
      const coveringAncestor = [...nextDirs].find((prefix) => isUnderDir(node.path, prefix));
      if (coveringAncestor) {
        nextDirs.delete(coveringAncestor);
        subtractPathFromDir(tree, coveringAncestor, node.path, nextDirs, nextDocs);
      }
      nextDocs.delete(node.document_id);
    }

    onChange({
      linkedDocIds: [...nextDocs],
      linkedDirPrefixes: [...nextDirs],
    });
  };

  if (tree.length === 0) {
    return (
      <div className="py-6">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可关联文档" />
      </div>
    );
  }

  const renderNodes = (nodes: readonly DocumentTreeNode[], depth: number) => (
    <div className="flex flex-col gap-0.5">
      {nodes.map((node) => {
        const paddingLeft = 10 + depth * 12;
        const isHovered = hoveredPath === node.path;
        const rowBg = isHovered ? token.colorFillTertiary : "transparent";

        if (node.kind === "dir") {
          const isOpen = openDirs[node.path] ?? false;
          const descIds = collectDescendantDocIds(node);
          const selectedCount = descIds.filter((id) => effectiveDocIds.has(id)).length;
          const isCoveredDirectly = [...dirSet].some((prefix) => isUnderDir(node.path, prefix));
          const checked =
            isCoveredDirectly || (descIds.length > 0 && selectedCount === descIds.length);
          const indeterminate = !checked && selectedCount > 0;

          return (
            <div key={node.path} className="flex flex-col gap-0.5">
              <div
                className="flex min-h-9 items-center gap-1.5 rounded-lg transition-colors duration-150 select-none"
                style={{ paddingLeft, paddingRight: 10, background: rowBg }}
                onMouseEnter={() => setHoveredPath(node.path)}
                onMouseLeave={() => setHoveredPath((prev) => (prev === node.path ? null : prev))}
                data-testid="zone-tree-dir"
                data-dir-path={node.path}
              >
                <button
                  type="button"
                  aria-label={isOpen ? `收起目录 ${node.name}` : `展开目录 ${node.name}`}
                  onClick={() => toggleDirOpen(node.path)}
                  className="flex h-5 w-4 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-xs"
                  style={{ color: token.colorTextTertiary }}
                  data-testid={`zone-dir-toggle-${node.path}`}
                >
                  {isOpen ? (
                    <CaretDownOutlined aria-hidden="true" />
                  ) : (
                    <CaretRightOutlined aria-hidden="true" />
                  )}
                </button>
                <Checkbox
                  checked={checked}
                  indeterminate={indeterminate}
                  aria-label={`选择目录 ${node.name}`}
                  onChange={(e) => handleToggleDir(node, e.target.checked)}
                  data-testid={`zone-dir-check-${node.path}`}
                />
                <span
                  aria-hidden="true"
                  className="inline-flex shrink-0"
                  style={{ color: token.colorTextTertiary }}
                >
                  {isOpen ? <FolderOpenOutlined /> : <FolderOutlined />}
                </span>
                <Typography.Text
                  className="min-w-0 flex-1 cursor-pointer"
                  ellipsis={{ tooltip: node.path }}
                  onClick={() => toggleDirOpen(node.path)}
                >
                  {node.name}
                </Typography.Text>
              </div>
              {isOpen && node.children && node.children.length > 0
                ? renderNodes(node.children, depth + 1)
                : null}
            </div>
          );
        }

        const isChecked = Boolean(node.document_id && effectiveDocIds.has(node.document_id));
        return (
          <div
            key={node.path}
            className="group flex min-h-9 items-center gap-1.5 rounded-lg transition-colors duration-150 select-none"
            style={{ paddingLeft, paddingRight: 10, background: rowBg }}
            onMouseEnter={() => setHoveredPath(node.path)}
            onMouseLeave={() => setHoveredPath((prev) => (prev === node.path ? null : prev))}
            data-testid="zone-tree-file"
            data-doc-path={node.path}
          >
            <span className="w-4 shrink-0" aria-hidden="true" />
            <Checkbox
              checked={isChecked}
              aria-label={`选择文档 ${node.name}`}
              onChange={(e) => handleToggleFile(node, e.target.checked)}
              data-testid={`zone-file-check-${node.path}`}
            />
            <FileTextOutlined
              aria-hidden="true"
              className="shrink-0"
              style={{ color: token.colorTextTertiary }}
            />
            <Typography.Text className="min-w-0 flex-1" ellipsis={{ tooltip: node.path }}>
              {node.name}
            </Typography.Text>
            {node.pii_tagged ? (
              <Tooltip
                title={node.pii_hit_summary ? `含敏感信息：${node.pii_hit_summary}` : "含敏感信息"}
              >
                <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                  PII
                </Tag>
              </Tooltip>
            ) : null}
            {onOpenDocument && node.document_id ? (
              <Tooltip title="在文档库中查看">
                <Button
                  type="text"
                  size="small"
                  icon={<ExportOutlined aria-hidden="true" />}
                  aria-label={`查看文档 ${node.name}`}
                  className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => onOpenDocument(node.document_id!)}
                  data-testid={`zone-file-open-${node.path}`}
                />
              </Tooltip>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className="max-h-[320px] overflow-x-hidden overflow-y-auto rounded-lg px-2 py-2"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="linked-doc-tree"
    >
      {renderNodes(tree, 0)}
    </div>
  );
}
