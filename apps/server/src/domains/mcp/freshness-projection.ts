import type { Evidence, EvidenceFreshnessStatus } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import { isEvidenceSourceExcluded } from "./gate-shared.js";

/**
 * v3.11（ADR-133 / AC-R10-17）：MCP 概念只读工具鲜度透传投影（零文件读取、零排除泄露）。
 * - 严格先经 `isEvidenceSourceExcluded` 过滤被排除/黑名单/卸载文档，绝不借鲜度字段泄露隐藏路径或变更信号；
 * - 对可见来源仅比对 `ReadModelStore` 内的 `content_hash`（零磁盘 I/O，守 M18 快照隔离约定）。
 */
export function computeMcpEvidenceFreshness(
  store: ReadModelStore,
  evidence: Evidence,
): EvidenceFreshnessStatus {
  const registeredDoc = store.getDocumentById(evidence.document_id);
  if (!registeredDoc || registeredDoc.document.mount_status !== "mounted") {
    return "source_deleted";
  }
  return registeredDoc.document.content_hash === evidence.content_hash ? "fresh" : "source_changed";
}

export function computeMcpConceptFreshness(
  store: ReadModelStore,
  evidenceList: readonly Evidence[],
): { readonly freshness: EvidenceFreshnessStatus; readonly stale_evidence_count: number } {
  let staleCount = 0;

  for (const ev of evidenceList) {
    // M18 数据门约定：isEvidenceSourceExcluded 已前置过滤被排除、黑名单、缺失及卸载文档，
    // 故可见证据在 MCP 侧仅存在 fresh / source_changed 两种状态，绝不借 source_deleted 泄露隐藏来源。
    if (isEvidenceSourceExcluded(store, ev)) {
      continue;
    }
    if (computeMcpEvidenceFreshness(store, ev) !== "fresh") {
      staleCount += 1;
    }
  }

  return {
    freshness: staleCount > 0 ? "source_changed" : "fresh",
    stale_evidence_count: staleCount,
  };
}
