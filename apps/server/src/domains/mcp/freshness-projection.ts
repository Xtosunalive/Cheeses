import {
  type Evidence,
  type EvidenceFreshnessStatus,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpEvidenceItem,
  type McpGetSourceExcerptOutput,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore, RuntimeConcept } from "../../core/read-model.js";
import {
  type EvaluatedEvidenceFreshness,
  aggregateConceptFreshness,
  evaluateEvidenceWithCache,
  parseLocatorLineNo,
} from "../ontology/index.js";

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
 * v3.11 / v3.14（ADR-133 / ADR-134 / AC-R10-17）：MCP 概念只读工具读时内容寻址与鲜度投影：
 * - 先排除黑名单/主动排除文档，绝不借鲜度或新行号字段泄露隐藏路径与变更信号；
 * - 对非排除来源与 Web 共用 `evaluateEvidenceWithCache`（零磁盘 I/O，按文档哈希内存缓存）。
 */
function evaluateMcpEvidenceAnchor(
  store: ReadModelStore,
  evidence: Evidence,
): EvaluatedEvidenceFreshness {
  if (isMcpSourceBlacklisted(store, evidence)) {
    return { status: "fresh" };
  }
  const registeredDoc = store.getDocumentById(evidence.document_id);
  return evaluateEvidenceWithCache(store, evidence, registeredDoc);
}

function computeMcpEvidenceFreshness(
  store: ReadModelStore,
  evidence: Evidence,
): EvidenceFreshnessStatus {
  return evaluateMcpEvidenceAnchor(store, evidence).status;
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

export function findMcpEvidenceByLocator(
  store: ReadModelStore,
  evidenceList: readonly Evidence[],
  documentId: string,
  locator: string,
): { readonly evidence: Evidence; readonly anchor: EvaluatedEvidenceFreshness } | undefined {
  const candidates = evidenceList.filter((entry) => entry.document_id === documentId);
  const exact = candidates.find((entry) => entry.locator === locator);
  if (exact) {
    return {
      evidence: exact,
      anchor: evaluateMcpEvidenceAnchor(store, exact),
    };
  }
  for (const entry of candidates) {
    if (isMcpSourceBlacklisted(store, entry)) {
      continue;
    }
    const anchor = evaluateMcpEvidenceAnchor(store, entry);
    if (anchor.resolvedLocator === locator) {
      return { evidence: entry, anchor };
    }
  }
  return undefined;
}

function resolveMcpExcerptLineNo(evidence: Evidence, anchor: EvaluatedEvidenceFreshness): number {
  return (
    (anchor.resolvedLocator ? parseLocatorLineNo(anchor.resolvedLocator) : null) ??
    parseLocatorLineNo(evidence.locator) ??
    Number(evidence.locator.slice(1))
  );
}

export function toMcpEvidenceItem(store: ReadModelStore, entry: Evidence): McpEvidenceItem {
  const anchor = evaluateMcpEvidenceAnchor(store, entry);
  return {
    ...entry,
    freshness: anchor.status,
    ...(anchor.resolvedLocator ? { resolved_locator: anchor.resolvedLocator } : {}),
    content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
    source_type: MCP_SOURCE_TYPE_USER_NOTE,
  };
}

export function buildMcpSourceExcerptFound(
  store: ReadModelStore,
  record: RuntimeConcept,
  matched: { readonly evidence: Evidence; readonly anchor: EvaluatedEvidenceFreshness },
  correlationId: string,
): Extract<McpGetSourceExcerptOutput, { status: "FOUND" }> {
  const { evidence, anchor } = matched;
  const resolvedLocator = anchor.resolvedLocator;
  const line = resolveMcpExcerptLineNo(evidence, anchor);
  const runtimeDoc = store.getDocumentById(evidence.document_id);
  const freshness = anchor.status;
  const drifted = runtimeDoc?.document.status === "drifted" || freshness !== "fresh";
  return {
    status: "FOUND",
    concept_id: record.concept.id,
    document_id: evidence.document_id,
    locator: evidence.locator,
    ...(resolvedLocator ? { resolved_locator: resolvedLocator } : {}),
    excerpt: evidence.excerpt,
    relative_path: evidence.relative_path,
    line,
    drifted,
    freshness,
    ontology_version: record.concept.ontology_version,
    content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
    source_type: MCP_SOURCE_TYPE_USER_NOTE,
    correlation_id: correlationId,
  };
}
