import type { ThemeMode } from "@/lib/theme";
import {
  AppstoreOutlined,
  MoonOutlined,
  ReloadOutlined,
  SunOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { Breadcrumb, Button, Tag, Tooltip } from "antd";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

export interface AppTopBarProps {
  libraryName?: string;
  breadcrumbs: BreadcrumbItem[];
  onBrandClick: () => void;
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
  onScanLibrary,
  onRebuildIndex,
  isScanning,
  isRebuilding,
  themeMode,
  resolvedDark,
  onToggleTheme,
}: AppTopBarProps) {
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
            className="t-13 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer bg-transparent border-0 p-0"
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </button>
        ) : (
          <span
            className="t-13 font-medium text-[var(--text-primary)]"
            data-testid={`breadcrumb-${index}`}
          >
            {crumb.label}
          </span>
        ),
    };
  });

  return (
    <header
      className="h-12 shrink-0 flex items-center justify-between gap-4 px-3 border-b-hairline bg-[var(--surface-panel)] select-none"
      data-testid="app-top-bar"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onBrandClick}
          className="flex items-center gap-2 px-1.5 py-1 rounded-[6px] hover:bg-[var(--surface-subtle)] transition-colors duration-150 ease-out cursor-pointer shrink-0 bg-transparent border-0"
          data-testid="brand-home"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent-text)] border-[0.5px] border-[var(--accent-border)]">
            <AppstoreOutlined className="text-[13px]" />
          </span>
          <span className="t-13 font-semibold tracking-tight text-[var(--text-primary)]">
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

      <div className="flex items-center gap-2 shrink-0">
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
    </header>
  );
}
