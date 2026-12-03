/**
 * Human-readable summaries for scan / rebuild results, surfaced as top-right
 * auto-dismiss Toasts (ADR-037) instead of the retired full-width banner.
 * Distinguishes ordinary documents, concept documents, moved documents and
 * dangling relations exactly like the former CleanupNoticeBanner copy.
 */
export interface ScanResultLike {
  scanned_docs: number;
  pending_count: number;
  auto_removed_docs: string[];
  auto_removed_concepts: string[];
  auto_moved_docs: Array<{ from_path: string; to_path: string }>;
  auto_cleaned_relations: Array<{ id: string; [key: string]: unknown }>;
}

export interface RebuildResultLike {
  concepts_count: number;
  relations_count: number;
  documents_count: number;
  auto_removed_concepts: string[];
  auto_cleaned_relations: Array<{ id: string; [key: string]: unknown }>;
}

export function summarizeScanCleanup(res: ScanResultLike): {
  level: "warning" | "info";
  text: string;
} {
  const segments: string[] = [];
  if (res.auto_removed_docs.length > 0) {
    const preview = res.auto_removed_docs.slice(0, 3).join("、");
    const suffix = res.auto_removed_docs.length > 3 ? ` 等 ${res.auto_removed_docs.length} 篇` : "";
    segments.push(`已自动移除 ${res.auto_removed_docs.length} 篇普通文档（${preview}${suffix}）`);
  }
  if (res.auto_removed_concepts.length > 0) {
    const preview = res.auto_removed_concepts.slice(0, 3).join("、");
    const suffix =
      res.auto_removed_concepts.length > 3 ? ` 等 ${res.auto_removed_concepts.length} 份` : "";
    segments.push(
      `已同步移除 ${res.auto_removed_concepts.length} 份概念文档（${preview}${suffix}）`,
    );
  }
  if (res.auto_moved_docs.length > 0) {
    const preview = res.auto_moved_docs
      .slice(0, 2)
      .map((item) => `${item.from_path} → ${item.to_path}`)
      .join("、");
    const suffix = res.auto_moved_docs.length > 2 ? ` 等 ${res.auto_moved_docs.length} 篇` : "";
    segments.push(
      `已同步更新 ${res.auto_moved_docs.length} 篇移动的普通文档路径（${preview}${suffix}）`,
    );
  }
  if (res.auto_cleaned_relations.length > 0) {
    segments.push(`已自动清理 ${res.auto_cleaned_relations.length} 条悬空关系`);
  }
  if (segments.length > 0) {
    return { level: "warning", text: segments.join("；") };
  }
  return {
    level: "info",
    text: `扫描完成：检查 ${res.scanned_docs} 篇普通文档，待确认概念 ${res.pending_count} 项`,
  };
}

export function summarizeRebuild(res: RebuildResultLike): {
  level: "warning" | "info";
  text: string;
} {
  if (res.auto_removed_concepts.length > 0 || res.auto_cleaned_relations.length > 0) {
    const segments: string[] = [];
    if (res.auto_removed_concepts.length > 0) {
      segments.push(`已同步移除 ${res.auto_removed_concepts.length} 份概念文档`);
    }
    if (res.auto_cleaned_relations.length > 0) {
      segments.push(`已自动清理 ${res.auto_cleaned_relations.length} 条悬空关系`);
    }
    return { level: "warning", text: segments.join("；") };
  }
  return {
    level: "info",
    text: `索引重建完成：已加载 ${res.concepts_count} 个概念、${res.relations_count} 条关系、${res.documents_count} 篇普通文档`,
  };
}
