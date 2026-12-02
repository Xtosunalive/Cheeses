import { Button } from "@/components/ui/Button";
import type { ThemeMode } from "@/lib/theme";
import { ChevronRight, Diamond, Moon, RefreshCw, RotateCcw, Sun } from "lucide-react";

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

  return (
    <header
      className="h-12 shrink-0 flex items-center justify-between gap-4 px-3 border-b-hairline bg-[var(--surface-panel)] select-none"
      data-testid="app-top-bar"
    >
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onBrandClick}
          className="flex items-center gap-2 px-1.5 py-1 rounded-[6px] hover:bg-[var(--surface-subtle)] transition-colors duration-150 ease-out cursor-pointer shrink-0"
          data-testid="brand-home"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent-text)] border-[0.5px] border-[var(--accent-border)]">
            <Diamond className="h-3.5 w-3.5" />
          </span>
          <span className="t-13 font-semibold tracking-tight text-[var(--text-primary)]">
            cheeses
          </span>
        </button>

        {libraryName ? (
          <span className="hidden sm:inline-flex items-center rounded-[4px] px-1.5 py-0.5 t-12 text-[var(--text-muted)] bg-[var(--surface-subtle)] border-hairline shrink-0">
            {libraryName}
          </span>
        ) : null}

        <nav
          aria-label="面包屑导航"
          className="flex items-center gap-1 min-w-0 overflow-hidden"
          data-testid="breadcrumbs"
        >
          {breadcrumbs.map((crumb, index) => {
            const isLast = index === breadcrumbs.length - 1;
            return (
              <div key={`${crumb.label}-${index}`} className="flex items-center gap-1 min-w-0">
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                {crumb.onClick && !isLast ? (
                  <button
                    type="button"
                    onClick={crumb.onClick}
                    className="t-13 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline truncate cursor-pointer transition-colors duration-150 ease-out"
                    data-testid={`breadcrumb-${index}`}
                  >
                    {crumb.label}
                  </button>
                ) : (
                  <span
                    className="t-13 font-medium text-[var(--text-primary)] truncate"
                    data-testid={`breadcrumb-${index}`}
                  >
                    {crumb.label}
                  </span>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <Button
          variant="secondary"
          size="sm"
          onClick={onScanLibrary}
          disabled={isScanning || isRebuilding}
          data-testid="action-scan-library"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? "animate-spin" : ""}`} />
          <span>{isScanning ? "扫描中..." : "扫描目录"}</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={onRebuildIndex}
          disabled={isScanning || isRebuilding}
          data-testid="action-rebuild-index"
        >
          <RotateCcw className={`h-3.5 w-3.5 ${isRebuilding ? "animate-spin" : ""}`} />
          <span>{isRebuilding ? "重建中..." : "重建索引"}</span>
        </Button>

        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleTheme}
          title={themeLabel}
          aria-label={themeLabel}
          data-testid="action-toggle-theme"
        >
          {resolvedDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </header>
  );
}
