import { Breadcrumb, Button, Dropdown, Tooltip, theme } from "antd";
import {
  ChevronDown,
  Database,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
} from "lucide-react";
import type { buildBreadcrumbs } from "./V313ShellSubNav";

const LIBRARIES = [
  { key: "rd", label: "研发知识库" },
  { key: "pd", label: "产品设计库" },
];

export function V313ShellTopBar({
  collapsed,
  onToggleCollapse,
  activeLibKey,
  onSelectLib,
  breadcrumbs,
  onOpenSearch,
  isDark,
  onToggleDark,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeLibKey: string;
  onSelectLib: (key: string) => void;
  breadcrumbs: ReturnType<typeof buildBreadcrumbs>;
  onOpenSearch: () => void;
  isDark: boolean;
  onToggleDark: () => void;
}) {
  const { token } = theme.useToken();
  const activeLibLabel = LIBRARIES.find((l) => l.key === activeLibKey)?.label ?? "研发知识库";
  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between gap-4 px-3 select-none"
      style={{
        background: token.colorBgContainer,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Tooltip title={collapsed ? "展开侧栏" : "收起侧栏"}>
          <Button
            type="text"
            icon={collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={onToggleCollapse}
          />
        </Tooltip>
        <Dropdown
          menu={{
            items: LIBRARIES.map((lib) => ({ key: lib.key, label: lib.label })),
            selectedKeys: [activeLibKey],
            onClick: ({ key }) => onSelectLib(key),
          }}
          trigger={["click"]}
        >
          <Button type="text" className="flex items-center gap-1.5">
            <Database aria-hidden="true" />
            <span>{activeLibLabel}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        </Dropdown>
        <span style={{ color: token.colorTextTertiary }}>/</span>
        <Breadcrumb items={breadcrumbs} className="min-w-0 truncate" />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="text"
          aria-label="全局搜索"
          onClick={onOpenSearch}
          className="flex items-center gap-1.5"
        >
          <Search aria-hidden="true" />
          <span
            className="micro rounded px-1.5 py-0.5"
            style={{ background: token.colorFillTertiary, color: token.colorTextTertiary }}
          >
            ⌘K
          </span>
        </Button>
        <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
          <Button
            type="text"
            icon={isDark ? <Sun /> : <Moon />}
            aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleDark}
            data-testid="v313-theme-toggle"
          />
        </Tooltip>
      </div>
    </header>
  );
}
