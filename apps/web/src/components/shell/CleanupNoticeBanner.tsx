import { Button } from "@/components/ui/Button";
import type { AutoCleanedRelation, AutoMovedDocument } from "@cheeses/shared";
import { Info, X } from "lucide-react";

export interface CleanupNoticeData {
  autoRemovedDocs: string[];
  autoRemovedConcepts?: string[];
  autoMovedDocs?: AutoMovedDocument[];
  autoCleanedRelations: AutoCleanedRelation[];
  summaryText?: string;
}

export interface CleanupNoticeBannerProps {
  notice: CleanupNoticeData | null;
  onDismiss: () => void;
}

export function CleanupNoticeBanner({ notice, onDismiss }: CleanupNoticeBannerProps) {
  if (!notice) return null;

  const removedDocs = notice.autoRemovedDocs;
  const removedConcepts = notice.autoRemovedConcepts ?? [];
  const movedDocs = notice.autoMovedDocs ?? [];

  const segments: string[] = [];
  if (removedDocs.length > 0) {
    const preview = removedDocs.slice(0, 3).join("、");
    const suffix = removedDocs.length > 3 ? ` 等 ${removedDocs.length} 篇` : "";
    segments.push(`已自动移除 ${removedDocs.length} 篇普通文档（${preview}${suffix}）`);
  }
  if (removedConcepts.length > 0) {
    const preview = removedConcepts.slice(0, 3).join("、");
    const suffix = removedConcepts.length > 3 ? ` 等 ${removedConcepts.length} 份` : "";
    segments.push(`已同步移除 ${removedConcepts.length} 份概念文档（${preview}${suffix}）`);
  }
  if (movedDocs.length > 0) {
    const preview = movedDocs
      .slice(0, 2)
      .map((item) => `${item.from_path} → ${item.to_path}`)
      .join("、");
    const suffix = movedDocs.length > 2 ? ` 等 ${movedDocs.length} 篇` : "";
    segments.push(`已同步更新 ${movedDocs.length} 篇移动的普通文档路径（${preview}${suffix}）`);
  }
  if (notice.autoCleanedRelations.length > 0) {
    segments.push(`已自动清理 ${notice.autoCleanedRelations.length} 条悬空关系`);
  }
  if (segments.length === 0 && notice.summaryText) {
    segments.push(notice.summaryText);
  }

  if (segments.length === 0) return null;

  const isCleanup =
    removedDocs.length > 0 || removedConcepts.length > 0 || notice.autoCleanedRelations.length > 0;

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
