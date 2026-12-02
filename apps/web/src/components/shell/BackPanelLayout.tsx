import { Button } from "@/components/ui/Button";
import { MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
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

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {collapsed ? (
        <aside className="flex w-10 shrink-0 flex-col items-center border-r-hairline bg-[var(--surface-panel)] py-2.5">
          <Button
            variant="ghost"
            size="icon"
            icon={<MenuUnfoldOutlined />}
            onClick={() => setCollapsed(false)}
            title={`展开${panelTitle}`}
            aria-label={`展开${panelTitle}`}
            data-testid="back-panel-expand"
          />
        </aside>
      ) : (
        <aside className="flex w-[256px] shrink-0 flex-col border-r-hairline bg-[var(--surface-panel)] min-h-0">
          <div className="h-11 shrink-0 flex items-center justify-between px-3.5 border-b-hairline">
            <span className="t-13 font-semibold text-[var(--text-primary)]">{panelTitle}</span>
            <Button
              variant="ghost"
              size="sm"
              icon={<MenuFoldOutlined />}
              onClick={() => setCollapsed(true)}
              aria-label={`收起${panelTitle}`}
              data-testid="back-panel-collapse"
            >
              收起
            </Button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">{sidebar}</div>
        </aside>
      )}

      <div className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">{children}</div>
    </div>
  );
}
