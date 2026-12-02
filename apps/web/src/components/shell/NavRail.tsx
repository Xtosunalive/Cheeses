import { cn } from "@/lib/cn";
import type { PrimarySection } from "@/lib/router";
import { BookOpen, FileText, Network } from "lucide-react";

export interface NavRailProps {
  activeSection: PrimarySection;
  onSelect: (section: PrimarySection) => void;
  pendingCount?: number;
  driftedCount?: number;
}

const NAV_ITEMS: ReadonlyArray<{
  id: PrimarySection;
  label: string;
  testId: string;
  icon: typeof BookOpen;
}> = [
  { id: "concepts", label: "概念库", testId: "nav-concepts", icon: BookOpen },
  { id: "graph", label: "图谱", testId: "nav-graph", icon: Network },
  { id: "documents", label: "文档库", testId: "nav-documents", icon: FileText },
];

export function NavRail({
  activeSection,
  onSelect,
  pendingCount = 0,
  driftedCount = 0,
}: NavRailProps) {
  return (
    <div className="relative w-12 shrink-0 border-r-hairline bg-[var(--surface-panel)]">
      <nav
        aria-label="主导航"
        className="group absolute inset-y-0 left-0 z-30 flex w-12 hover:w-[164px] flex-col gap-1 overflow-hidden border-r-hairline bg-[var(--surface-panel)] px-1.5 py-2.5 transition-[width,box-shadow] duration-200 ease-out hover:shadow-md"
        data-testid="nav-rail"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const badgeCount =
            item.id === "concepts" ? pendingCount : item.id === "documents" ? driftedCount : 0;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={isActive ? "page" : undefined}
              data-testid={item.testId}
              className={cn(
                "relative flex h-9 items-center gap-2.5 rounded-[6px] px-2 transition-colors duration-150 ease-out cursor-pointer text-left overflow-hidden",
                isActive
                  ? "bg-[var(--accent-soft)] text-[var(--accent-text)] border-[0.5px] border-[var(--accent-border)]"
                  : "text-[var(--text-secondary)] border-[0.5px] border-transparent hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]",
              )}
            >
              <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
                <Icon className="h-4 w-4" />
                {badgeCount > 0 ? (
                  <span
                    className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--amber-9)] group-hover:opacity-0 transition-opacity duration-150 ease-out"
                    aria-hidden="true"
                  />
                ) : null}
              </span>

              <span className="t-13 font-medium whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity duration-150 ease-out flex-1 truncate">
                {item.label}
              </span>

              {badgeCount > 0 ? (
                <span className="t-12 tabular-nums rounded-[4px] px-1.5 py-0.5 bg-[var(--amber-3)] text-[var(--amber-11)] border-[0.5px] border-[var(--amber-6)] opacity-0 group-hover:opacity-100 transition-opacity duration-150 ease-out shrink-0">
                  {badgeCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
