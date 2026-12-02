import { Button } from "@/components/ui/Button";
import type { AutoCleanedRelation } from "@cheeses/shared";
import { Info, X } from "lucide-react";

export interface CleanupNoticeData {
  autoRemovedDocs: string[];
  autoCleanedRelations: AutoCleanedRelation[];
  summaryText?: string;
}

export interface CleanupNoticeBannerProps {
  notice: CleanupNoticeData | null;
  onDismiss: () => void;
}

export function CleanupNoticeBanner({ notice, onDismiss }: CleanupNoticeBannerProps) {
  if (!notice) return null;

  const segments: string[] = [];
  if (notice.autoRemovedDocs.length > 0) {
    const preview = notice.autoRemovedDocs.slice(0, 3).join("、");
    const suffix =
      notice.autoRemovedDocs.length > 3 ? ` 等 ${notice.autoRemovedDocs.length} 篇` : "";
    segments.push(`已自动移除 ${notice.autoRemovedDocs.length} 篇缺失文档（${preview}${suffix}）`);
  }
  if (notice.autoCleanedRelations.length > 0) {
    segments.push(`已自动清理 ${notice.autoCleanedRelations.length} 条悬空关系`);
  }
  if (segments.length === 0 && notice.summaryText) {
    segments.push(notice.summaryText);
  }

  if (segments.length === 0) return null;

  const isCleanup = notice.autoRemovedDocs.length > 0 || notice.autoCleanedRelations.length > 0;

  return (
    <output
      className="shrink-0 flex w-full items-center justify-between gap-3 px-4 py-2 border-b-hairline t-12"
      style={{
        backgroundColor: isCleanup ? "var(--amber-3)" : "var(--indigo-3)",
        color: isCleanup ? "var(--amber-11)" : "var(--indigo-11)",
        borderBottomColor: isCleanup ? "var(--amber-6)" : "var(--indigo-6)",
      }}
      data-testid="cleanup-notice-banner"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Info className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{segments.join("；")}</span>
      </div>
      <Button
        variant="ghost"
        size="icon"
        onClick={onDismiss}
        aria-label="关闭提示条"
        data-testid="btn-dismiss-cleanup-notice"
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </output>
  );
}
