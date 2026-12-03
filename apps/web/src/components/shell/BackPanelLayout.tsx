import { MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import { Button, theme } from "antd";
import { type ReactNode, useState } from "react";

export interface BackPanelLayoutProps {
  panelTitle: string;
  sidebar: ReactNode;
  children: ReactNode;
  defaultCollapsed?: boolean;
}

export function BackPanelLayout({
  panelTitle,
  sidebar,
  children,
  defaultCollapsed = false,
}: BackPanelLayoutProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const { token } = theme.useToken();

  if (collapsed) {
    return (
      <div className="flex h-full min-h-0 flex-1 overflow-hidden">
        <aside
          className="flex w-10 shrink-0 flex-col items-center py-2.5"
          style={{
            background: token.colorBgLayout,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Button
            type="text"
            size="small"
            icon={<MenuUnfoldOutlined />}
            onClick={() => setCollapsed(false)}
            title={`展开${panelTitle}`}
            aria-label={`展开${panelTitle}`}
            data-testid="back-panel-expand"
          />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <aside
        className="flex min-h-0 w-[256px] shrink-0 flex-col"
        style={{
          background: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div
          className="flex h-11 shrink-0 items-center justify-between px-3.5"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <span className="t-14 font-semibold" style={{ color: token.colorText }}>
            {panelTitle}
          </span>
          <Button
            type="text"
            size="small"
            icon={<MenuFoldOutlined />}
            onClick={() => setCollapsed(true)}
            aria-label={`收起${panelTitle}`}
            data-testid="back-panel-collapse"
          >
            收起
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{sidebar}</div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  );
}
