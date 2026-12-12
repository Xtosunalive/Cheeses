import { LibrarySwitcher } from "@/components/shell/LibrarySwitcher";
import { UserMenu } from "@/components/shell/UserMenu";
import type { ThemeMode } from "@/lib/theme";
import { Badge, Breadcrumb, Button, Layout, Tooltip, Typography, theme } from "antd";
import { Inbox, Moon, Search, Sun } from "lucide-react";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

function resolveSearchShortcutLabel(): string {
  if (typeof navigator === "undefined") {
    return "搜索（⌘K）";
  }
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? "";
  const isApple = /(Mac|iPhone|iPad|iPod)/i.test(platform);
  return isApple ? "搜索（⌘K）" : "搜索（Ctrl+K）";
}

export interface AppTopBarProps {
  libraryName?: string;
  onLibrarySwitched?: () => void;
  breadcrumbs: BreadcrumbItem[];
  onBrandClick: () => void;
  onOpenGlobalSearch: () => void;
  governancePendingCount?: number;
  onOpenGovernance?: () => void;
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

/**
 * 顶栏（ADR-054① 演进 ADR-037/046）：品牌 + 面包屑 + 全局 ⌘K 搜索 + 主题切换。
 * 同步状态图标已正式退役删除，同步流水与「立即校准｜重建搜索索引」兜底维护
 * 收口进「设置 → 模型、MCP 与日志」统一运行与审计流水卡。
 */
export function AppTopBar({
  libraryName,
  onLibrarySwitched,
  breadcrumbs,
  onBrandClick,
  onOpenGlobalSearch,
  governancePendingCount = 0,
  onOpenGovernance,
  themeMode,
  resolvedDark,
  onToggleTheme,
}: AppTopBarProps) {
  const { token } = theme.useToken();

  const themeLabel =
    themeMode === "system" ? "跟随系统主题" : themeMode === "dark" ? "深色主题" : "浅色主题";

  const antBreadcrumbItems = breadcrumbs.map((crumb, index) => {
    const isLast = index === breadcrumbs.length - 1;
    return {
      key: `${crumb.label}-${index}`,
      title:
        crumb.onClick && !isLast ? (
          <Typography.Text
            className="cursor-pointer"
            ellipsis={{ tooltip: crumb.label }}
            style={{ color: token.colorTextSecondary }}
            onClick={crumb.onClick}
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </Typography.Text>
        ) : (
          <Typography.Text
            className="font-medium"
            ellipsis={{ tooltip: crumb.label }}
            style={{ color: token.colorText }}
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </Typography.Text>
        ),
    };
  });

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
        <button
          type="button"
          onClick={onBrandClick}
          className="flex shrink-0 cursor-pointer items-center gap-2 rounded-[6px] border-0 bg-transparent px-1.5 py-1 transition-colors duration-150 ease-out hover:opacity-80"
          data-testid="brand-home"
        >
          <img
            src={resolvedDark ? "/brand-logo.png" : "/brand-logo-dark.png"}
            alt="cheeses"
            className="size-6 object-contain"
            draggable={false}
          />
        </button>

        <LibrarySwitcher libraryName={libraryName} onLibrarySwitched={onLibrarySwitched} />

        <nav aria-label="面包屑导航" className="min-w-0 overflow-hidden" data-testid="breadcrumbs">
          <Breadcrumb items={antBreadcrumbItems} />
        </nav>
      </div>

      <div className="flex min-w-0 items-center gap-2">
        {onOpenGovernance ? (
          <Tooltip title="待办">
            <Badge count={governancePendingCount} size="small" overflowCount={99}>
              <Button
                type="text"
                size="middle"
                icon={<Inbox aria-hidden="true" />}
                aria-label="待办"
                onClick={onOpenGovernance}
                data-testid="top-governance-badge"
              />
            </Badge>
          </Tooltip>
        ) : null}

        {/* v1.2（ADR-068 ⑨ / ADR-063）：搜索入口纯图标化，⌘K / Ctrl+K 热键按平台提示 */}
        <Tooltip title={resolveSearchShortcutLabel()} trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="middle"
            icon={<Search aria-hidden="true" />}
            aria-label="搜索"
            onClick={onOpenGlobalSearch}
            data-testid="global-search-trigger"
          />
        </Tooltip>

        <Tooltip title={themeLabel}>
          <Button
            type="text"
            size="middle"
            icon={resolvedDark ? <Sun /> : <Moon />}
            onClick={onToggleTheme}
            aria-label={themeLabel}
            data-testid="action-toggle-theme"
          />
        </Tooltip>

        <UserMenu />
      </div>
    </Layout.Header>
  );
}
