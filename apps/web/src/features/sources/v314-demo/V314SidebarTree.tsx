import { Button, Collapse, Empty, Typography, theme } from "antd";
import { useState } from "react";
import { DocumentTreeRows } from "../DocumentTreeRows";
import { DEMO_EXCLUDED_PATHS, DEMO_TREE_NODES } from "./v314-demo-data";

export interface V314SidebarTreeProps {
  selectedDirPath: string | null;
  onSelectDir: (dirPath: string | null) => void;
  statusOverrides?: ReadonlyMap<string, "synced" | "drifted">;
}

/**
 * 嵌入合并侧栏的数据源目录树（仅本地交互状态，无接口请求）。
 */
export function V314SidebarTree({
  selectedDirPath,
  onSelectDir,
  statusOverrides,
}: V314SidebarTreeProps) {
  const { token } = theme.useToken();
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({
    产品笔记: true,
    工程规范: true,
    复盘归档: false,
  });

  const handleToggleDir = (dirPath: string) => {
    setOpenDirs((prev) => ({ ...prev, [dirPath]: !prev[dirPath] }));
  };

  const allSelected = selectedDirPath === null;

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-transparent">
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 px-1">
        <Button
          type="text"
          size="small"
          className="px-1.5!"
          style={{
            color: allSelected ? token.colorPrimary : token.colorTextSecondary,
            fontWeight: allSelected ? 500 : undefined,
          }}
          onClick={() => onSelectDir(null)}
        >
          全部文档
        </Button>
      </div>

      <nav
        aria-label="文档目录树"
        className="cheeses-doc-tree min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-1 py-1"
      >
        {DEMO_TREE_NODES.length === 0 ? (
          <div className="py-8">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无文档" />
          </div>
        ) : (
          <div role="tree" aria-label="文档目录树">
            <DocumentTreeRows
              nodes={
                statusOverrides && statusOverrides.size > 0
                  ? DEMO_TREE_NODES.map((node) => ({
                      ...node,
                      children: node.children?.map((child) =>
                        statusOverrides.has(child.document_id ?? "")
                          ? {
                              ...child,
                              status: statusOverrides.get(child.document_id ?? "") ?? child.status,
                            }
                          : child,
                      ),
                    }))
                  : DEMO_TREE_NODES
              }
              selectedDirPath={selectedDirPath}
              openDirs={openDirs}
              isExcluding={false}
              onToggleDir={handleToggleDir}
              onSelectDir={onSelectDir}
              onSelectDocument={() => undefined}
              onExcludeDir={() => undefined}
              onDirDragStart={() => undefined}
              onDirDragEnd={() => undefined}
            />
          </div>
        )}
      </nav>

      <div
        className="shrink-0"
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillQuaternary,
        }}
      >
        <Collapse
          ghost
          size="small"
          defaultActiveKey={["excluded"]}
          items={[
            {
              key: "excluded",
              label: (
                <Typography.Text type="secondary" className="micro">
                  {`已排除目录（${DEMO_EXCLUDED_PATHS.length}）`}
                </Typography.Text>
              ),
              children: (
                <div className="space-y-1.5 pb-1">
                  {DEMO_EXCLUDED_PATHS.map((entry) => (
                    <div
                      key={entry.path_prefix}
                      className="flex min-w-0 items-center justify-between gap-2"
                    >
                      <Typography.Text className="micro min-w-0 flex-1" ellipsis>
                        {entry.path_prefix}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
