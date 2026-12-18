import { theme } from "antd";
import type { ReactNode } from "react";

export interface SinglePageViewProps {
  children: ReactNode;
  sidePanel: ReactNode;
  rightInsetPx?: number;
  /**
   * 主区内容列最大宽度（px，缺省 760）。v3.6.2 / M41：数据源阅读页传 680 以获得
   * 长文阅读列宽；概念详情等其他页面缺省零变化。
   */
  contentMaxWidth?: number;
  /**
   * v3.6.2 / M41 验收修订：贴顶页头（如文档详情 48px 标题条）——置于滚动区之外、
   * 从面板顶部起排，与文档树顶栏 / 检查器页签头 48px 顶对齐；缺省零变化。
   */
  header?: ReactNode;
}

export function SinglePageView({
  children,
  sidePanel,
  rightInsetPx = 0,
  contentMaxWidth = 760,
  header,
}: SinglePageViewProps) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex h-full min-h-0 flex-1 overflow-hidden"
      style={{ background: token.colorBgContainer }}
    >
      {header !== undefined ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="shrink-0 px-6">{header}</div>
          <div
            className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5 transition-[padding] duration-200"
            style={rightInsetPx > 0 ? { paddingRight: rightInsetPx + 24 } : undefined}
          >
            <div className="mx-auto space-y-5" style={{ maxWidth: contentMaxWidth }}>
              {children}
            </div>
          </div>
        </div>
      ) : (
        <div
          className="min-w-0 flex-1 overflow-y-auto px-6 py-5 transition-[padding] duration-200"
          style={rightInsetPx > 0 ? { paddingRight: rightInsetPx + 24 } : undefined}
        >
          <div className="mx-auto space-y-5" style={{ maxWidth: contentMaxWidth }}>
            {children}
          </div>
        </div>
      )}
      {sidePanel}
    </div>
  );
}
