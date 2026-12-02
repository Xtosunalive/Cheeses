import type { AutoCleanedRelation, AutoMovedDocument } from "@cheeses/shared";
import { Alert } from "antd";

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
    <div className="shrink-0" data-testid="cleanup-notice-banner">
      <Alert
        banner
        type={isCleanup ? "warning" : "info"}
        title={segments.join("；")}
        closable={{
          closeIcon: true,
          "aria-label": "关闭提示条",
        }}
        onClose={onDismiss}
      />
    </div>
  );
}
