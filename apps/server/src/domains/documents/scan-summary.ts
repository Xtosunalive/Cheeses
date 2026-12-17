import type {
  AutoMovedDocument,
  Concept,
  IgnorePathEntry,
  InvalidConceptSummary,
  PendingConcept,
  ScanLibraryResponse,
  SourceDocument,
} from "@cheeses/shared";
import { isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";

export interface SkippedScanEntry {
  readonly reason: string;
}

export interface ScanSummaryConceptRecord {
  readonly concept: Concept;
  readonly format_error?: InvalidConceptSummary["error"];
}

/** 可见待确认候选计数（ADR-071 ② 隔离口径；与 tree.ts / detail.ts 同谓词零缓存）。 */
export function countVisiblePendingConcepts(
  pendingConcepts: Iterable<PendingConcept>,
  ignorePaths: readonly IgnorePathEntry[],
  resolveDoc: (docId: string) => SourceDocument | undefined,
): number {
  let count = 0;
  for (const pending of pendingConcepts) {
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) continue;
    if (
      pending.evidence.length > 0 &&
      pending.evidence.every((ev) => !resolveDoc(ev.document_id))
    ) {
      continue;
    }
    count += 1;
  }
  return count;
}

/** EC-05「超 10 MB 跳过并记日志」：零跳过时返回 null，否则返回紧凑汇总行。 */
export function formatSkippedSummaryMessage(skipped: readonly SkippedScanEntry[]): string | null {
  if (skipped.length === 0) return null;
  const tooLarge = skipped.filter((item) => item.reason === "too_large").length;
  const blacklisted = skipped.filter((item) => item.reason === "blacklisted").length;
  const others = skipped.length - tooLarge - blacklisted;
  return `[cheeses] 本次扫描跳过 ${skipped.length} 个文件（超大 ${tooLarge}、黑名单 ${blacklisted}、其他 ${others}）\n`;
}

/** 纯函数：组装全库扫描响应（零数据库、零磁盘扫描）。 */
export function buildScanLibrarySummary(input: {
  readonly scannedDocs: number;
  readonly activeDocuments: readonly SourceDocument[];
  readonly conceptRecords: Iterable<ScanSummaryConceptRecord>;
  readonly pendingConcepts: Iterable<PendingConcept>;
  readonly ignorePaths: readonly IgnorePathEntry[];
  readonly resolveDoc: (docId: string) => SourceDocument | undefined;
  readonly autoRemovedDocs: string[];
  readonly autoRemovedConcepts: string[];
  readonly autoMovedDocs: AutoMovedDocument[];
  readonly autoCleanedRelations: ScanLibraryResponse["auto_cleaned_relations"];
}): ScanLibraryResponse {
  // 拉黑冻结期不参与计数（ADR-039 三维正交）：drifted_count 只统计未拉黑文档。
  const driftedCount = input.activeDocuments.filter(
    (doc) => !doc.excluded_by_blacklist && doc.status === "drifted",
  ).length;

  const invalidConcepts: InvalidConceptSummary[] = [];
  for (const rec of input.conceptRecords) {
    if (rec.concept.format_status === "invalid" && rec.format_error) {
      invalidConcepts.push({
        id: rec.concept.id,
        note_path: rec.concept.note_path,
        name: rec.concept.name,
        error: rec.format_error,
      });
    }
  }
  invalidConcepts.sort((a, b) => a.note_path.localeCompare(b.note_path));

  return {
    scanned_docs: input.scannedDocs,
    drifted_count: driftedCount,
    auto_removed_docs: input.autoRemovedDocs,
    auto_removed_concepts: input.autoRemovedConcepts,
    auto_moved_docs: input.autoMovedDocs,
    auto_cleaned_relations: input.autoCleanedRelations,
    invalid_concepts: invalidConcepts,
    pending_count: countVisiblePendingConcepts(
      input.pendingConcepts,
      input.ignorePaths,
      input.resolveDoc,
    ),
  };
}
