import { toast } from "@/lib/toast";
import type { DiscoveryRunResponse } from "@cheeses/shared";

/**
 * 发现完成的统一反馈文案（M9 契约 07：设置页 / 单篇文档页 / 目录树三处入口共用，
 * 保持逐字一致， pii_skipped_count > 0 时追加跳过敏感文档数）。
 */
export function toastDiscoveryResult(result: DiscoveryRunResponse): void {
  const skippedSuffix =
    result.pii_skipped_count > 0 ? `、跳过敏感文档 ${result.pii_skipped_count} 篇` : "";
  toast.success(
    `发现完成：新增待确认概念 ${result.pending_concepts_added} 条、归并建议 ${result.clusters_added} 组、候选关系 ${result.pending_relations_added} 条${skippedSuffix}`,
  );
}
