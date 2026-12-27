import { useIsMergedSubNav } from "@/components/shell/MergedSubNavContext";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { DocumentTreeNode, GetSettingsResponse, IgnorePathEntry } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, Empty, Tooltip, Typography, theme } from "antd";
import { PanelLeftClose } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DocumentTreeRows } from "./DocumentTreeRows";
import { ExcludedDirsCollapse } from "./ExcludedDirsCollapse";

const OPEN_STATE_STORAGE_KEY = "cheeses.docTree.openState";

function readOpenDirs(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(OPEN_STATE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeOpenDirs(state: Record<string, boolean>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OPEN_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 隐私模式或配额受限时静默降级，仅不跨刷新记忆展开态。
  }
}

function findAncestorDirPaths(
  nodes: readonly DocumentTreeNode[],
  predicate: (node: DocumentTreeNode) => boolean,
  ancestors: readonly string[] = [],
): string[] | null {
  for (const node of nodes) {
    if (predicate(node)) {
      return [...ancestors];
    }
    if (node.kind === "dir" && node.children && node.children.length > 0) {
      const found = findAncestorDirPaths(node.children, predicate, [...ancestors, node.path]);
      if (found) return found;
    }
  }
  return null;
}

function normalizePrefix(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function matchesPrefix(relPath: string, prefix: string): boolean {
  const cleanRel = normalizePrefix(relPath);
  const cleanPrefix = normalizePrefix(prefix);
  if (!cleanRel || !cleanPrefix) return false;
  return cleanRel === cleanPrefix || cleanRel.startsWith(`${cleanPrefix}/`);
}

function pruneTreeByPrefixes(
  nodes: readonly DocumentTreeNode[],
  prefixes: readonly string[],
): DocumentTreeNode[] {
  if (prefixes.length === 0) return [...nodes];
  const out: DocumentTreeNode[] = [];
  for (const node of nodes) {
    if (prefixes.some((prefix) => matchesPrefix(node.path, prefix))) {
      continue;
    }
    if (node.kind === "dir" && node.children) {
      const nextChildren = pruneTreeByPrefixes(node.children, prefixes);
      if (nextChildren.length > 0) {
        out.push({ ...node, children: nextChildren });
      }
    } else {
      out.push(node);
    }
  }
  return out;
}

export interface DocumentTreeSidebarProps {
  tree: DocumentTreeNode[];
  excludedPaths: IgnorePathEntry[];
  selectedDocumentId?: string;
  selectedDirPath: string | null;
  onSelectDocument: (documentId: string) => void;
  onSelectDir: (dirPath: string | null) => void;
  onDirExcluded?: (excludedPrefix: string) => void;
  onCollapsePanel?: () => void;
  embedded?: boolean;
}

function useExcludeDirMutation(
  onDirExcluded: ((excludedPrefix: string) => void) | undefined,
  setPendingExcludePrefixes: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["settings", "ignore-paths", "add"],
    mutationFn: (pathPrefix: string) =>
      apiClient.addIgnorePath({ source_root: "default", path_prefix: pathPrefix }),
    onMutate: async (pathPrefix) => {
      await queryClient.cancelQueries({ queryKey: ["documents-tree"] });
      setPendingExcludePrefixes((prev) => new Set(prev).add(pathPrefix));
    },
    onSuccess: async (res, pathPrefix) => {
      onDirExcluded?.(pathPrefix);
      queryClient.setQueryData<GetSettingsResponse>(queryKeys.settings, (prev) =>
        prev ? { ...prev, ignore_paths: res.ignore_paths } : prev,
      );
      queryClient.removeQueries({ queryKey: ["documents-tree"], type: "inactive" });
      toast.success(`已排除目录：${pathPrefix}`);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "排除目录失败，请重试。");
    },
    onSettled: (_data, _error, pathPrefix) => {
      setPendingExcludePrefixes((prev) => {
        const next = new Set(prev);
        next.delete(pathPrefix);
        return next;
      });
    },
  });
}

/**
 * 文档库左侧目录树面板（ADR-045）：1:1 复刻 auto-ontology `BackPanelLayout + DataTree`。
 * - 顶栏二元：「全部文档」归位 + 右上角面板折叠按钮（仅看有改动筛选随静态汇总表退役，
 *   待处理统一走收件箱总览待处理队列，ADR-079）；
 * - 树体紧凑缩进（12px/层）、展开态 localStorage 记忆、目录原生 HTML5 拖拽至底部排除；
 * - 底部挂载默认收起的 AntD Collapse「已排除目录」折叠区。
 */
export function DocumentTreeSidebar({
  tree,
  excludedPaths,
  selectedDocumentId,
  selectedDirPath,
  onSelectDocument,
  onSelectDir,
  onDirExcluded,
  onCollapsePanel,
  embedded,
}: DocumentTreeSidebarProps) {
  const { token } = theme.useToken();
  const isMergedSubNav = useIsMergedSubNav();
  const isEmbedded = embedded ?? isMergedSubNav;
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>(() => readOpenDirs());
  const [draggingDirPath, setDraggingDirPath] = useState<string | null>(null);
  const [pendingExcludePrefixes, setPendingExcludePrefixes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const draggingDirPathRef = useRef<string | null>(null);

  const visibleTree = useMemo(() => {
    const prefixes = [
      ...excludedPaths.map((e) => e.path_prefix),
      ...Array.from(pendingExcludePrefixes),
    ];
    return pruneTreeByPrefixes(tree, prefixes);
  }, [tree, excludedPaths, pendingExcludePrefixes]);

  // 选中嵌套目录或文档（如表格目录列反选 / URL 直达）时自动展开其祖先路径
  useEffect(() => {
    const ancestors = selectedDocumentId
      ? findAncestorDirPaths(tree, (n) => n.kind === "file" && n.document_id === selectedDocumentId)
      : selectedDirPath
        ? findAncestorDirPaths(tree, (n) => n.kind === "dir" && n.path === selectedDirPath)
        : null;
    if (!ancestors || ancestors.length === 0) return;

    setOpenDirs((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const ancestor of ancestors) {
        if (next[ancestor] !== true) {
          next[ancestor] = true;
          changed = true;
        }
      }
      if (!changed) return prev;
      writeOpenDirs(next);
      return next;
    });
  }, [tree, selectedDocumentId, selectedDirPath]);

  const excludeMutation = useExcludeDirMutation(onDirExcluded, setPendingExcludePrefixes);

  const triggerExclude = (dirPath: string) => {
    if (excludeMutation.isPending) return;
    excludeMutation.mutate(dirPath);
  };

  const handleToggleDir = (dirPath: string) => {
    setOpenDirs((prev) => {
      const currentDepth = dirPath.split("/").length - 1;
      const wasOpen = prev[dirPath] ?? currentDepth <= 1;
      const next = { ...prev, [dirPath]: !wasOpen };
      writeOpenDirs(next);
      return next;
    });
  };

  const handleSelectDir = (dirPath: string) => {
    onSelectDir(dirPath);
  };

  const handleDirDragStart = (dirPath: string) => {
    draggingDirPathRef.current = dirPath;
    // 延后一帧切换投放区 UI，避免 Chromium 在 dragstart 同步布局抖动时提前取消拖拽
    requestAnimationFrame(() => {
      if (draggingDirPathRef.current === dirPath) {
        setDraggingDirPath(dirPath);
      }
    });
  };

  const handleDirDragReset = () => {
    draggingDirPathRef.current = null;
    setDraggingDirPath(null);
  };

  const allSelected = !selectedDocumentId && selectedDirPath === null;

  return (
    <div
      className="flex h-full min-w-0 flex-col overflow-hidden"
      style={{ background: isEmbedded ? "transparent" : token.colorBgContainer }}
    >
      <div
        className={`flex shrink-0 items-center justify-between gap-1 ${isEmbedded ? "h-9 px-1" : "h-12 px-2.5"}`}
        style={isEmbedded ? undefined : { borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Button
          type="text"
          size="small"
          className="px-1.5!"
          style={{
            color: allSelected ? token.colorPrimary : token.colorTextSecondary,
            fontWeight: allSelected ? 500 : undefined,
          }}
          onClick={() => onSelectDir(null)}
          data-testid="doc-tree-all"
        >
          全部文档
        </Button>

        {!isEmbedded && onCollapsePanel ? (
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip title="收起文档目录">
              <Button
                type="text"
                size="small"
                icon={<PanelLeftClose aria-hidden="true" />}
                aria-label="收起文档目录"
                data-testid="doc-tree-collapse-btn"
                onClick={onCollapsePanel}
              />
            </Tooltip>
          </div>
        ) : null}
      </div>

      <nav
        aria-label="文档目录树"
        data-testid="cheeses-doc-tree"
        className="cheeses-doc-tree min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2"
      >
        {visibleTree.length === 0 ? (
          <div className="py-8">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无活跃文档" />
          </div>
        ) : (
          <div role="tree" aria-label="文档目录树">
            <DocumentTreeRows
              nodes={visibleTree}
              selectedDocumentId={selectedDocumentId}
              selectedDirPath={selectedDirPath}
              openDirs={openDirs}
              isExcluding={excludeMutation.isPending}
              onToggleDir={handleToggleDir}
              onSelectDir={handleSelectDir}
              onSelectDocument={onSelectDocument}
              onExcludeDir={triggerExclude}
              onDirDragStart={handleDirDragStart}
              onDirDragEnd={handleDirDragReset}
            />
          </div>
        )}
      </nav>

      <ExcludedDirsCollapse
        excludedPaths={excludedPaths}
        draggingDirPath={draggingDirPath}
        draggingDirPathRef={draggingDirPathRef}
        onExcludeDroppedDir={triggerExclude}
        onDragReset={handleDirDragReset}
      />
    </div>
  );
}
