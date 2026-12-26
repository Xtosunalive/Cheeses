import type { Evidence, EvidenceFreshnessStatus } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { aggregateConceptFreshness, evaluateEvidenceFreshnessPure } from "../ontology/index.js";

function isMcpSourceBlacklisted(store: ReadModelStore, evidence: Evidence): boolean {
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  if (isBlacklistedRelPath(evidence.relative_path, ignorePaths)) {
    return true;
  }
  const registeredDoc = store.getDocumentById(evidence.document_id);
  if (!registeredDoc) {
    return false;
  }
  return (
    registeredDoc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(registeredDoc.document.relative_path, ignorePaths)
  );
}

/**
 * v3.11（ADR-133 / AC-R10-17）：MCP 概念只读工具鲜度透传投影（零文件读取、零排除泄露）：
 * - 先排除黑名单/主动排除文档，绝不借鲜度字段泄露隐藏路径或变更信号；
 * - 对非排除来源与 Web 共用同一 `evaluateEvidenceFreshnessPure`（消费运行态内存 `content_markdown`，
 *   零磁盘 I/O）：仅改无关行仍为 `fresh`、引用行变更报 `source_changed`、真实删除报 `source_deleted`。
 */
export function computeMcpEvidenceFreshness(
  store: ReadModelStore,
  evidence: Evidence,
): EvidenceFreshnessStatus {
  if (isMcpSourceBlacklisted(store, evidence)) {
    return "fresh";
  }
  const registeredDoc = store.getDocumentById(evidence.document_id);
  if (!registeredDoc || registeredDoc.document.mount_status !== "mounted") {
    return "source_deleted";
  }
  if (registeredDoc.document.content_hash === evidence.content_hash) {
    return "fresh";
  }
  const docLines =
    typeof registeredDoc.content_markdown === "string"
      ? registeredDoc.content_markdown.split(/\r?\n/)
      : undefined;
  return evaluateEvidenceFreshnessPure({
    evidence,
    docExists: true,
    docRelativePath: registeredDoc.document.relative_path,
    docContentHash: registeredDoc.document.content_hash,
    ...(docLines ? { docLines } : {}),
  }).status;
}

export function computeMcpConceptFreshness(
  store: ReadModelStore,
  evidenceList: readonly Evidence[],
): { readonly freshness: EvidenceFreshnessStatus; readonly stale_evidence_count: number } {
  const statuses: EvidenceFreshnessStatus[] = [];
  let staleCount = 0;

  for (const ev of evidenceList) {
    if (isMcpSourceBlacklisted(store, ev)) {
      continue;
    }
    const status = computeMcpEvidenceFreshness(store, ev);
    statuses.push(status);
    if (status !== "fresh") {
      staleCount += 1;
    }
  }

  return {
    freshness: aggregateConceptFreshness(statuses),
    stale_evidence_count: staleCount,
  };
}
