import { LibrarySwitcher } from "@/components/shell/LibrarySwitcher";
import { UserMenu } from "@/components/shell/UserMenu";
import type { ThemeMode } from "@/lib/theme";
import { Badge, Breadcrumb, Button, Layout, Tooltip, Typography, theme } from "antd";
import { Inbox, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun } from "lucide-react";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

function resolveSearchShortcutLabel(): string {
  if (typeof navigator === "undefined") return "搜索（⌘K）";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? "";
  return /(Mac|iPhone|iPad|iPod)/i.test(platform) ? "搜索（⌘K）" : "搜索（Ctrl+K）";
}

export interface AppTopBarProps {
  libraryName?: string;
  onLibrarySwitched?: () => void;
  manageLibrariesRequest?: number;
  breadcrumbs: BreadcrumbItem[];
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onBrandClick?: () => void;
  onOpenGlobalSearch: () => void;
  governancePendingCount?: number;
  onOpenGovernance?: () => void;
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

/** 顶栏：接入合并侧栏时保留折叠按钮、切库、面包屑与搜索/主题；独立渲染时兼容待办与用户菜单。 */
export function AppTopBar(props: AppTopBarProps) {
  const { token } = theme.useToken();
  const { breadcrumbs, sidebarCollapsed = false, onToggleSidebar, onBrandClick } = props;
  const hasMergedSidebar = Boolean(onToggleSidebar);
  const themeLabel =
    props.themeMode === "system"
      ? "跟随系统主题"
      : props.themeMode === "dark"
        ? "深色主题"
        : "浅色主题";
  const sidebarLabel = sidebarCollapsed ? "展开侧栏" : "收起侧栏";
  const antBreadcrumbItems = breadcrumbs.map((crumb, index) => {
    const clickable = Boolean(crumb.onClick && index < breadcrumbs.length - 1);
    return {
      key: `${crumb.label}-${index}`,
      title: (
        <Typography.Text
          className={clickable ? "cursor-pointer" : "font-medium"}
          ellipsis={{ tooltip: crumb.label }}
          style={{ color: clickable ? token.colorTextSecondary : token.colorText }}
          onClick={clickable ? crumb.onClick : undefined}
          data-testid={`breadcrumb-${index}`}
        >
          {crumb.label}
        </Typography.Text>
      ),
    };
  });
  const logoSrc = props.resolvedDark ? "/brand-logo.png" : "/brand-logo-dark.png";

  return (
    <Layout.Header
      className="flex shrink-0 items-center justify-between gap-4 select-none"
      style={{
        background: token.colorBgContainer,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
        padding: "0 12px",
      }}
      data-testid="app-top-bar"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {onToggleSidebar ? (
          <Tooltip title={sidebarLabel} placement="bottom">
            <Button
              type="text"
              size="middle"
              icon={
                sidebarCollapsed ? (
                  <PanelLeftOpen aria-hidden="true" />
                ) : (
                  <PanelLeftClose aria-hidden="true" />
                )
              }
              aria-label={sidebarLabel}
              onClick={onToggleSidebar}
              data-testid="btn-toggle-sidebar"
            />
          </Tooltip>
        ) : onBrandClick ? (
          <button
            type="button"
            onClick={onBrandClick}
            className="flex shrink-0 cursor-pointer items-center gap-2 rounded-[6px] border-0 bg-transparent px-1.5 py-1 transition-colors duration-150 ease-out hover:opacity-80"
            data-testid="brand-home"
          >
            <img src={logoSrc} alt="cheeses" className="size-6 object-contain" draggable={false} />
          </button>
        ) : null}
        <LibrarySwitcher
          libraryName={props.libraryName}
          onLibrarySwitched={props.onLibrarySwitched}
          manageOpenRequest={props.manageLibrariesRequest}
        />
        <nav aria-label="面包屑导航" className="min-w-0 overflow-hidden" data-testid="breadcrumbs">
          <Breadcrumb items={antBreadcrumbItems} />
        </nav>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        {!hasMergedSidebar && props.onOpenGovernance ? (
          <Tooltip title="待办" placement="bottom">
            <Badge count={props.governancePendingCount ?? 0} size="small" overflowCount={99}>
              <Button
                type="text"
                size="middle"
                icon={<Inbox aria-hidden="true" />}
                aria-label="待办"
                onClick={props.onOpenGovernance}
                data-testid="top-governance-badge"
              />
            </Badge>
          </Tooltip>
        ) : null}
        <Tooltip
          title={resolveSearchShortcutLabel()}
          trigger={["hover", "focus"]}
          placement="bottom"
        >
          <Button
            type="text"
            size="middle"
            icon={<Search aria-hidden="true" />}
            aria-label="搜索"
            onClick={props.onOpenGlobalSearch}
            data-testid="global-search-trigger"
          />
        </Tooltip>
        <Tooltip title={themeLabel} placement="bottom">
          <Button
            type="text"
            size="middle"
            icon={props.resolvedDark ? <Sun /> : <Moon />}
            onClick={props.onToggleTheme}
            aria-label={themeLabel}
            data-testid="action-toggle-theme"
          />
        </Tooltip>
        {!hasMergedSidebar ? <UserMenu /> : null}
      </div>
    </Layout.Header>
  );
}
