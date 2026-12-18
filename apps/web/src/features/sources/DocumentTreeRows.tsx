import { displayFileName } from "@/lib/file-name";
import type { DocumentTreeNode } from "@cheeses/shared";
import { Button, Dropdown, Tooltip, Typography, theme } from "antd";
import { ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { type DragEvent, type KeyboardEvent, useState } from "react";
import { DRAG_DIR_MIME } from "./ExcludedDirsCollapse";

export interface DocumentTreeRowsProps {
  nodes: readonly DocumentTreeNode[];
  depth?: number;
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  openDirs: Readonly<Record<string, boolean>>;
  isExcluding: boolean;
  /** v3.0 M22：最近一次语义发现失败的文档错误摘要（按 document_id 映射），树行尾呈 8px 红点。 */
  discoveryErrorByDocId?: Readonly<Record<string, string>>;
  onToggleDir: (dirPath: string) => void;
  onSelectDir: (dirPath: string) => void;
  onSelectDocument: (documentId: string) => void;
  onExcludeDir: (dirPath: string) => void;
  onDirDragStart: (dirPath: string) => void;
  onDirDragEnd: () => void;
}

function buildDirMenu(
  dirPath: string,
  isExcluding: boolean,
  onExcludeDir: (dirPath: string) => void,
) {
  return {
    items: [
      {
        key: "exclude-dir",
        disabled: isExcluding,
        label: <span data-testid="menu-exclude-dir">排除此目录</span>,
      },
    ],
    onClick: ({ domEvent }: { domEvent: { stopPropagation: () => void } }) => {
      domEvent.stopPropagation();
      onExcludeDir(dirPath);
    },
  };
}

interface DocumentTreeDirRowProps {
  node: DocumentTreeNode;
  isOpen: boolean;
  isSelected: boolean;
  rowStyle: React.CSSProperties;
  isExcluding: boolean;
  token: ReturnType<typeof theme.useToken>["token"];
  onToggleDir: (dirPath: string) => void;
  onSelectDir: (dirPath: string) => void;
  onExcludeDir: (dirPath: string) => void;
  onDirDragStart: (event: DragEvent<HTMLDivElement>, dirPath: string) => void;
  onDirDragEnd: () => void;
  onHoverChange: (path: string | null) => void;
}

/** 目录行（目录标题层：次级色 + medium，展开三角 + 悬停操作，v3.6.2 / M41 纯拆）。 */
function DocumentTreeDirRow({
  node,
  isOpen,
  isSelected,
  rowStyle,
  isExcluding,
  token,
  onToggleDir,
  onSelectDir,
  onExcludeDir,
  onDirDragStart,
  onDirDragEnd,
  onHoverChange,
}: DocumentTreeDirRowProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelectDir(node.path);
    } else if (event.key === "ArrowRight" && !isOpen) {
      event.preventDefault();
      onToggleDir(node.path);
    } else if (event.key === "ArrowLeft" && isOpen) {
      event.preventDefault();
      onToggleDir(node.path);
    }
  };

  return (
    <Dropdown trigger={["contextMenu"]} menu={buildDirMenu(node.path, isExcluding, onExcludeDir)}>
      <div
        role="treeitem"
        aria-expanded={isOpen}
        aria-selected={isSelected}
        draggable={!isExcluding}
        data-testid="doc-tree-dir"
        data-dir-path={node.path}
        data-selected={isSelected ? "true" : "false"}
        onMouseEnter={() => onHoverChange(node.path)}
        onMouseLeave={() => onHoverChange(null)}
        onClick={() => onSelectDir(node.path)}
        onKeyDown={handleKeyDown}
        onDragStart={(event) => onDirDragStart(event, node.path)}
        onDragEnd={onDirDragEnd}
        className="group relative flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md transition-colors duration-150 select-none"
        style={rowStyle}
      >
        <button
          type="button"
          aria-label={isOpen ? `收起目录 ${node.name}` : `展开目录 ${node.name}`}
          data-testid={`dir-toggle-${node.path}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleDir(node.path);
          }}
          className="flex h-5 w-4 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 micro"
          style={{ color: isSelected ? token.colorText : token.colorTextTertiary }}
        >
          {isOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button>

        <Typography.Text
          className="min-w-0 flex-1"
          ellipsis={{ tooltip: node.name }}
          style={{ color: "inherit", fontWeight: 500 }}
        >
          {node.name}
        </Typography.Text>

        <Dropdown trigger={["click"]} menu={buildDirMenu(node.path, isExcluding, onExcludeDir)}>
          <Button
            type="text"
            size="small"
            icon={<Ellipsis aria-hidden="true" />}
            aria-label={`目录操作：${node.name}`}
            data-testid={`dir-menu-${node.path}`}
            className="absolute! top-1/2 right-1.5 h-6! w-6! -translate-y-1/2 p-0! opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
            style={{ background: token.colorBgContainer }}
            onClick={(event) => event.stopPropagation()}
          />
        </Dropdown>
      </div>
    </Dropdown>
  );
}

interface DocumentTreeFileRowProps {
  node: DocumentTreeNode;
  isSelected: boolean;
  rowStyle: React.CSSProperties;
  token: ReturnType<typeof theme.useToken>["token"];
  discoveryErrorByDocId?: Readonly<Record<string, string>>;
  onSelectDocument: (documentId: string) => void;
  onHoverChange: (path: string | null) => void;
}

/** 文档行（文档名层：三级色，PII 徽章与 8px 改动/失败点，v3.6.2 / M41 纯拆）。 */
function DocumentTreeFileRow({
  node,
  isSelected,
  rowStyle,
  token,
  discoveryErrorByDocId,
  onSelectDocument,
  onHoverChange,
}: DocumentTreeFileRowProps) {
  return (
    <button
      type="button"
      aria-current={isSelected ? "page" : undefined}
      data-testid="doc-tree-file"
      data-doc-path={node.path}
      data-selected={isSelected ? "true" : "false"}
      onMouseEnter={() => onHoverChange(node.path)}
      onMouseLeave={() => onHoverChange(null)}
      onClick={() => {
        if (node.document_id) onSelectDocument(node.document_id);
      }}
      className="flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-md border-0 text-left transition-colors duration-150 select-none"
      style={rowStyle}
    >
      <span className="w-4 shrink-0" aria-hidden="true" />
      <Typography.Text
        className="min-w-0 flex-1"
        ellipsis={{ tooltip: displayFileName(node.name) }}
        style={{ color: "inherit", fontWeight: isSelected ? 500 : undefined }}
      >
        {displayFileName(node.name)}
      </Typography.Text>
      {node.pii_tagged ? (
        <Tooltip
          title={node.pii_hit_summary ? `含敏感信息：${node.pii_hit_summary}` : "含敏感信息"}
        >
          {/* ADR-080 零彩底：琥珀点 + 中性小徽章替代黄底 Tag */}
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 micro"
            style={{
              background: token.colorFillQuaternary,
              color: token.colorTextSecondary,
            }}
            data-testid="doc-tree-pii-tag"
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: token.colorWarning }}
            />
            PII
          </span>
        </Tooltip>
      ) : null}
      {(() => {
        const discoveryError =
          node.discovery_error ??
          (node.document_id ? discoveryErrorByDocId?.[node.document_id] : undefined);
        if (discoveryError) {
          return (
            <Tooltip title={`AI 发现失败：${discoveryError}`}>
              <span
                data-testid="doc-tree-discovery-failed-dot"
                aria-label={`AI 发现失败：${discoveryError}`}
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: token.colorError }}
              />
            </Tooltip>
          );
        }
        if (node.status === "drifted") {
          return (
            <Tooltip title="原文有改动">
              <span
                data-testid="doc-tree-drifted-dot"
                aria-label="原文有改动"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: token.colorWarning }}
              />
            </Tooltip>
          );
        }
        return null;
      })()}
    </button>
  );
}

/**
 * 1:1 复刻 auto-ontology `DataTree` 行规格（ADR-045；v3.6.2 / M41 密度与灰阶修订）：
 * - 行高 min-h-8 (32px)、圆角 rounded-md、紧凑缩进 `10 + depth * 12` px；
 * - 选中项中性浅灰底（colorFillSecondary）+ 主文字色；非选中弱化：目录行次级色 medium
 *   承担目录标题层，文档行三级色承担文档名层，悬停微深（colorFillTertiary）；
 * - 行尾零常驻占位：目录操作按钮仅在 hover/focus 浮层覆盖，完整释放标题阅读宽度；
 * - 有改动文件采用 8px 柔和琥珀点（Tooltip「原文有改动」），彻底去除刺眼大红角标；
 * - 原生 HTML5 `draggable` 显式写入 `effectAllowed="move"` + `DRAG_DIR_MIME` + `text/plain`，
 *   根治真机浏览器中 rc-tree 吞 drop 导致拖拽排除不发请求的问题。
 */
export function DocumentTreeRows({
  nodes,
  depth = 0,
  selectedDocumentId,
  selectedDirPath,
  openDirs,
  isExcluding,
  discoveryErrorByDocId,
  onToggleDir,
  onSelectDir,
  onSelectDocument,
  onExcludeDir,
  onDirDragStart,
  onDirDragEnd,
}: DocumentTreeRowsProps) {
  const { token } = theme.useToken();
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  const handleDirDragStart = (event: DragEvent<HTMLDivElement>, dirPath: string) => {
    if (isExcluding) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_DIR_MIME, dirPath);
    event.dataTransfer.setData("text/plain", dirPath);
    onDirDragStart(dirPath);
  };

  return (
    <div className="flex flex-col gap-0.5">
      {nodes.map((node) => {
        const isDir = node.kind === "dir";
        const isOpen = isDir ? (openDirs[node.path] ?? depth <= 1) : false;
        const isSelected = isDir
          ? !selectedDocumentId && selectedDirPath === node.path
          : Boolean(selectedDocumentId && node.document_id === selectedDocumentId);
        const isHovered = hoveredPath === node.path;
        const paddingLeft = 10 + depth * 12;

        // v3.6.2 / M41 文档树密度与灰阶：行高收紧、选中态改中性浅灰（colorFillSecondary），
        // 非选中项弱化——目录行次级色 + 中等字重承担「目录标题」层，文档行三级色承担「文档名」层。
        const rowStyle: React.CSSProperties = {
          paddingLeft,
          paddingRight: 10,
          background: isSelected
            ? token.colorFillSecondary
            : isHovered
              ? token.colorFillTertiary
              : "transparent",
          color: isSelected
            ? token.colorText
            : isDir
              ? token.colorTextSecondary
              : token.colorTextTertiary,
        };

        if (isDir) {
          return (
            <div key={node.path} className="flex flex-col gap-0.5">
              <DocumentTreeDirRow
                node={node}
                isOpen={isOpen}
                isSelected={isSelected}
                rowStyle={rowStyle}
                isExcluding={isExcluding}
                token={token}
                onToggleDir={onToggleDir}
                onSelectDir={onSelectDir}
                onExcludeDir={onExcludeDir}
                onDirDragStart={handleDirDragStart}
                onDirDragEnd={onDirDragEnd}
                onHoverChange={(path) =>
                  path
                    ? setHoveredPath(path)
                    : setHoveredPath((prev) => (prev === node.path ? null : prev))
                }
              />

              {isOpen && node.children && node.children.length > 0 ? (
                <DocumentTreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  selectedDocumentId={selectedDocumentId}
                  selectedDirPath={selectedDirPath}
                  openDirs={openDirs}
                  isExcluding={isExcluding}
                  discoveryErrorByDocId={discoveryErrorByDocId}
                  onToggleDir={onToggleDir}
                  onSelectDir={onSelectDir}
                  onSelectDocument={onSelectDocument}
                  onExcludeDir={onExcludeDir}
                  onDirDragStart={onDirDragStart}
                  onDirDragEnd={onDirDragEnd}
                />
              ) : null}
            </div>
          );
        }

        return (
          <DocumentTreeFileRow
            key={node.path}
            node={node}
            isSelected={isSelected}
            rowStyle={rowStyle}
            token={token}
            discoveryErrorByDocId={discoveryErrorByDocId}
            onSelectDocument={onSelectDocument}
            onHoverChange={(path) =>
              path
                ? setHoveredPath(path)
                : setHoveredPath((prev) => (prev === node.path ? null : prev))
            }
          />
        );
      })}
    </div>
  );
}
