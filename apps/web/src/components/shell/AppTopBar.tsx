import type { ThemeMode } from "@/lib/theme";
import {
  AppstoreOutlined,
  MoonOutlined,
  ReloadOutlined,
  SearchOutlined,
  SunOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { Breadcrumb, Button, Input, Layout, Tag, Tooltip, theme } from "antd";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

export interface AppTopBarProps {
  libraryName?: string;
  breadcrumbs: BreadcrumbItem[];
  onBrandClick: () => void;
  onOpenGlobalSearch: () => void;
  onScanLibrary: () => void;
  onRebuildIndex: () => void;
  isScanning: boolean;
  isRebuilding: boolean;
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

export function AppTopBar({
  libraryName,
  breadcrumbs,
  onBrandClick,
  onOpenGlobalSearch,
  onScanLibrary,
  onRebuildIndex,
  isScanning,
  isRebuilding,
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
          <button
            type="button"
            onClick={crumb.onClick}
            className="t-12 cursor-pointer border-0 bg-transparent p-0 hover:underline"
            style={{ color: token.colorTextSecondary }}
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </button>
        ) : (
          <span
            className="t-12 font-medium"
            style={{ color: token.colorText }}
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </span>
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
            <AppstoreOutlined className="text-[13px]" />
          </span>
          <span className="t-14 font-semibold tracking-tight" style={{ color: token.colorText }}>
            cheeses
          </span>
        </button>

        {libraryName && libraryName.trim().toLowerCase() !== "cheeses" ? (
          <Tag className="hidden sm:inline-flex" style={{ marginInlineEnd: 0 }}>
            {libraryName}
          </Tag>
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
              <span
                className="t-12"
                style={{ color: token.colorTextQuaternary }}
                aria-hidden="true"
              >
                ⌘K
              </span>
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

        <Button
          size="middle"
          icon={
            <span aria-hidden="true">
              <SyncOutlined spin={isScanning} />
            </span>
          }
          onClick={onScanLibrary}
          disabled={isScanning || isRebuilding}
          data-testid="action-scan-library"
        >
          {isScanning ? "扫描中..." : "扫描目录"}
        </Button>

        <Button
          size="middle"
          icon={
            <span aria-hidden="true">
              <ReloadOutlined spin={isRebuilding} />
            </span>
          }
          onClick={onRebuildIndex}
          disabled={isScanning || isRebuilding}
          data-testid="action-rebuild-index"
        >
          {isRebuilding ? "重建中..." : "重建索引"}
        </Button>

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
