import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { FolderOutlined, InboxOutlined } from "@ant-design/icons";
import type { GetSettingsResponse, IgnorePathEntry } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Collapse, Typography, theme } from "antd";
import { type DragEvent, type RefObject, useState } from "react";

export const DRAG_DIR_MIME = "application/x-cheeses-dir";

export interface ExcludedDirsCollapseProps {
  excludedPaths: IgnorePathEntry[];
  draggingDirPath: string | null;
  draggingDirPathRef: RefObject<string | null>;
  onExcludeDroppedDir: (dirPath: string) => void;
  onDragReset: () => void;
}

/**
 * 文档树底部「已排除目录」折叠区（ADR-044 / ADR-045）：
 * - 复用 AntD 6 原生 Collapse + Button + Typography，默认收起、浅灰底清晰分区；
 * - 拖拽目录期间展示明显的高亮投放区（内层 pointer-events-none 避免子元素闪烁触发 dragLeave），
 *   经 `draggingDirPathRef` + `DRAG_DIR_MIME` + `text/plain` 三重兜底，确保真机松手 100% 触发排除请求；
 * - 展开后展示人工排除目录（并发安全按行「取消排除」）与系统自动排除说明。
 */
export function ExcludedDirsCollapse({
  excludedPaths,
  draggingDirPath,
  draggingDirPathRef,
  onExcludeDroppedDir,
  onDragReset,
}: ExcludedDirsCollapseProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [isDropOver, setIsDropOver] = useState(false);
  const [restoringKeys, setRestoringKeys] = useState<ReadonlySet<string>>(() => new Set());

  const restoreMutation = useMutation({
    mutationKey: ["settings", "ignore-paths", "remove"],
    mutationFn: (entry: { source_root: string; path_prefix: string }) =>
      apiClient.removeIgnorePath({
        source_root: entry.source_root,
        path_prefix: entry.path_prefix,
      }),
    onMutate: async (entry) => {
      await queryClient.cancelQueries({ queryKey: ["documents-tree"] });
      const key = `${entry.source_root}::${entry.path_prefix}`;
      setRestoringKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    },
    onSuccess: async (res, entry) => {
      queryClient.setQueryData<GetSettingsResponse>(queryKeys.settings, (prev) =>
        prev ? { ...prev, ignore_paths: res.ignore_paths } : prev,
      );
      queryClient.removeQueries({ queryKey: ["documents-tree"], type: "inactive" });
      if (res.restored_docs_count && res.restored_docs_count > 0) {
        toast.success(`已取消排除 ${entry.path_prefix}，恢复 ${res.restored_docs_count} 篇文档`);
      } else {
        toast.success(`已取消排除：${entry.path_prefix}`);
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "取消排除失败，请重试。");
    },
    onSettled: (_data, _error, entry) => {
      const key = `${entry.source_root}::${entry.path_prefix}`;
      setRestoringKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    },
  });

  const canAcceptDrag = (event: DragEvent<HTMLDivElement>): boolean => {
    if (draggingDirPathRef.current || draggingDirPath) return true;
    const types = Array.from(event.dataTransfer?.types ?? []);
    return types.includes(DRAG_DIR_MIME) || types.includes("text/plain");
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canAcceptDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    if (!isDropOver) setIsDropOver(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDropOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const droppedDir =
      draggingDirPathRef.current ??
      draggingDirPath ??
      (event.dataTransfer?.getData(DRAG_DIR_MIME) || event.dataTransfer?.getData("text/plain"));
    setIsDropOver(false);
    onDragReset();
    if (droppedDir?.trim()) {
      onExcludeDroppedDir(droppedDir.trim());
    }
  };

  const headerLabel =
    excludedPaths.length > 0 ? `已排除目录（${excludedPaths.length}）` : "已排除目录";

  return (
    <div
      data-testid="excluded-dirs-dropzone"
      data-drop-active={isDropOver ? "true" : "false"}
      onDragOver={handleDragOver}
      onDragEnter={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="shrink-0 transition-colors duration-150"
      style={{
        borderTop: draggingDirPath
          ? `1.5px dashed ${token.colorPrimary}`
          : `1px solid ${token.colorBorderSecondary}`,
        background: isDropOver
          ? token.colorPrimaryBgHover
          : draggingDirPath
            ? token.colorPrimaryBg
            : token.colorFillQuaternary,
      }}
    >
      {draggingDirPath ? (
        <div
          className="pointer-events-none flex min-h-[44px] items-center justify-center gap-2 px-3 py-2.5"
          data-testid="excluded-dirs-header"
        >
          <InboxOutlined style={{ color: token.colorPrimary }} aria-hidden="true" />
          <Typography.Text
            style={{ color: token.colorPrimary, fontWeight: 500 }}
            ellipsis={{ tooltip: draggingDirPath }}
          >
            {isDropOver ? `松开以排除：${draggingDirPath}` : `拖放到此处排除「${draggingDirPath}」`}
          </Typography.Text>
        </div>
      ) : (
        <Collapse
          ghost
          size="small"
          defaultActiveKey={[]}
          items={[
            {
              key: "excluded",
              label: (
                <Typography.Text
                  type="secondary"
                  ellipsis={{ tooltip: headerLabel }}
                  data-testid="excluded-dirs-header"
                >
                  {headerLabel}
                </Typography.Text>
              ),
              children: (
                <div className="space-y-2 pb-1" data-testid="excluded-dirs-panel">
                  {excludedPaths.length === 0 ? (
                    <Typography.Text type="secondary" className="block">
                      可将上方目录拖到此处，或右键目录排除
                    </Typography.Text>
                  ) : (
                    <div className="max-h-[160px] space-y-1 overflow-y-auto">
                      {excludedPaths.map((entry) => {
                        const entryKey = `${entry.source_root}::${entry.path_prefix}`;
                        const isRestoring = restoringKeys.has(entryKey);
                        return (
                          <div
                            key={entryKey}
                            className="flex min-w-0 items-center justify-between gap-2"
                            data-testid={`excluded-dir-item-${entry.path_prefix}`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <FolderOutlined
                                className="shrink-0"
                                style={{ color: token.colorTextTertiary }}
                                aria-hidden="true"
                              />
                              <Typography.Text
                                className="min-w-0 flex-1"
                                ellipsis={{ tooltip: entry.path_prefix }}
                              >
                                {entry.path_prefix}
                              </Typography.Text>
                            </div>
                            <Button
                              type="link"
                              size="small"
                              className="shrink-0 px-1!"
                              loading={isRestoring}
                              disabled={isRestoring}
                              onClick={() => {
                                if (!isRestoring) restoreMutation.mutate(entry);
                              }}
                              data-testid={`restore-excluded-${entry.path_prefix}`}
                            >
                              取消排除
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <Typography.Text
                    type="secondary"
                    className="block pt-1"
                    style={{
                      color: token.colorTextTertiary,
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    已自动排除概念与系统结构目录
                  </Typography.Text>
                </div>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}
