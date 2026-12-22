import type { ScanLibraryResponse, SyncLogTrigger } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * sync_logs 中文摘要与状态指纹（契约 06 §五.7，自 `service.ts` 拆出以守模块行数红线）：
 * - 摘要仅输出扫描基数与非零变化项，去零值噪声；
 * - 指纹用于识别 watcher 补跑轮是否真有状态变动，避免单次文件操作刷出冗余流水。
 */

const SYNC_TRIGGER_SUMMARY_PREFIX: Record<SyncLogTrigger, string> = {
  boot: "启动同步",
  watcher: "自动同步",
  manual_calibrate: "手动校准",
  blacklist_change: "排除目录变更",
};

export function formatSyncSummary(trigger: SyncLogTrigger, result: ScanLibraryResponse): string {
  const prefix = SYNC_TRIGGER_SUMMARY_PREFIX[trigger];
  const parts: string[] = [`扫描 ${result.scanned_docs} 篇`];
  if (result.drifted_count > 0) {
    parts.push(`漂移 ${result.drifted_count} 篇`);
  }
  if (result.auto_moved_docs.length > 0) {
    parts.push(`移动 ${result.auto_moved_docs.length} 篇`);
  }
  if (result.auto_removed_docs.length > 0) {
    parts.push(`移除 ${result.auto_removed_docs.length} 篇`);
  }
  if (result.auto_cleaned_relations.length > 0) {
    parts.push(`清理关系 ${result.auto_cleaned_relations.length} 条`);
  }
  if (result.pending_count > 0) {
    parts.push(`待确认 ${result.pending_count} 项`);
  }
  return `${prefix}完成：${parts.join("，")}`;
}

export function computeSyncStateFingerprint(store: ReadModelStore): string {
  const docs = store
    .listDocuments()
    .map(
      (d) =>
        `${d.document.id}|${d.document.relative_path}|${d.document.content_hash}|${d.document.status}|${d.document.excluded_by_blacklist ? 1 : 0}`,
    )
    .sort()
    .join(";");
  const concepts = [...store.conceptsById.values()]
    .map((c) => `${c.concept.id}|${c.file_sha256}|${c.concept.format_status}`)
    .sort()
    .join(";");
  const relations = store
    .listRelations()
    .map((r) => r.id)
    .sort()
    .join(",");
  const pending = [...store.pendingConcepts.keys()].sort().join(",");
  return `${docs}#${concepts}#${relations}#${pending}`;
}
