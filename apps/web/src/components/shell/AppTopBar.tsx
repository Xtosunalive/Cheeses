import { SyncStatusCapsule } from "@/components/shell/SyncStatusCapsule";
import type { ThemeMode } from "@/lib/theme";
import { AppstoreOutlined, MoonOutlined, SearchOutlined, SunOutlined } from "@ant-design/icons";
import { Breadcrumb, Button, Input, Layout, Tag, Tooltip, Typography, theme } from "antd";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

export interface AppTopBarProps {
  libraryName?: string;
  breadcrumbs: BreadcrumbItem[];
  onBrandClick: () => void;
  onOpenGlobalSearch: () => void;
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

/**
 * 顶栏（ADR-037）：品牌 + 面包屑 + 全局搜索 + 自动同步胶囊 + 主题切换。
 * 旧手动「扫描目录 / 重建索引」按钮已撤除（维护操作收口同步胶囊）。
 */
export function AppTopBar({
  libraryName,
  breadcrumbs,
  onBrandClick,
  onOpenGlobalSearch,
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
          <span
            className="flex h-6 w-6 items-center justify-center rounded-[6px]"
            style={{
              background: token.colorPrimaryBg,
              color: token.colorPrimary,
              border: `0.5px solid ${token.colorPrimaryBorder}`,
            }}
          >
            <AppstoreOutlined aria-hidden="true" />
          </span>
          <Typography.Text strong className="tracking-tight">
            cheeses
          </Typography.Text>
        </button>

        {libraryName && libraryName.trim().toLowerCase() !== "cheeses" ? (
          <Tag className="hidden sm:inline-flex">{libraryName}</Tag>
        ) : null}

        <nav aria-label="面包屑导航" className="min-w-0 overflow-hidden" data-testid="breadcrumbs">
          <Breadcrumb items={antBreadcrumbItems} />
        </nav>
      </div>

      <div className="flex min-w-0 items-center gap-2">
        <div
          className="min-w-0 cursor-pointer"
          onClick={onOpenGlobalSearch}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              onOpenGlobalSearch();
            }
          }}
          data-testid="global-search-trigger-box"
        >
          <Input
            readOnly
            size="middle"
            className="w-[220px] min-w-0"
            placeholder="搜索概念、属性、文档…"
            prefix={
              <SearchOutlined style={{ color: token.colorTextQuaternary }} aria-hidden="true" />
            }
            suffix={
              <Typography.Text style={{ color: token.colorTextQuaternary }} aria-hidden="true">
                ⌘K
              </Typography.Text>
            }
            onClick={onOpenGlobalSearch}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                onOpenGlobalSearch();
              }
            }}
            aria-label="全局搜索"
            data-testid="global-search-trigger"
          />
        </div>

        <SyncStatusCapsule />

        <Tooltip title={themeLabel}>
          <Button
            type="text"
            size="middle"
            icon={resolvedDark ? <SunOutlined /> : <MoonOutlined />}
            onClick={onToggleTheme}
            aria-label={themeLabel}
            data-testid="action-toggle-theme"
          />
        </Tooltip>
      </div>
    </Layout.Header>
  );
}
