import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpMemoryEvidenceCard,
  type McpMemoryRouteStatus,
  type McpSearchMemoryInput,
  type McpSearchMemoryOutput,
  parseLocatorLine,
} from "@cheeses/shared";
import type { ReadModelStore, RuntimeConcept } from "../../core/read-model.js";
import { toMcpEvidenceItem } from "./freshness-projection.js";
import {
  type McpAuditIdentity,
  type McpAuditWriter,
  isEvidenceSourceExcluded,
  resolveMcpCorrelationId,
  sanitizeAuditQuerySnippet,
  truncatePassageExcerpt,
} from "./gate-shared.js";
import {
  type VisibleConceptAnchor,
  buildPassageEvidenceCard,
  mergeMemoryEvidenceCards,
  resolveOverallMemoryStatus,
  resolvePassageRouteStatus,
} from "./memory-gate-pure.js";
import type { McpPassageGate } from "./passage-gate.js";
import type { McpReadGate } from "./read-gate.js";

/**
 * v3.15（ADR-135 / AC-R10-19 / UI-R10-06）：`search_memory` 只读证据记忆编排门。
 * - 先分别过既有概念读门（`McpReadGate`）与原段目录门（`McpPassageGate`），绝不直连存储绕过门禁；
 * - 概念证据优先，其后补充已授权原段（同文档行区间重叠去重，绝不整篇去重）；
 * - 原段仅复用经概念读门校验的可见、已确认归属，否则 `concept_id / concept_name` 均为 `null`；
 * - 统一挂接当前 `correlation_id` 与令牌级审计，审计详情不记录任何未授权候选计数、路径或原文。
 */

export interface McpMemoryGateDeps {
  readonly store: ReadModelStore;
  readonly readGate: McpReadGate;
  readonly passageGate: McpPassageGate;
  readonly auditWriter: McpAuditWriter;
}

const CONCEPT_ROUTE_STATUS: McpMemoryRouteStatus = {
  recall_route: "concept",
  retrieval_status: "exact",
  degraded_reason: null,
};

/** 从上游原段门最多抓取 50 条候选，避免重叠去重后填不满 limit（最高 20）。 */
const MEMORY_PASSAGE_FETCH_LIMIT = 50;

function resolveEffectiveEvidenceLine(locator: string, resolvedLocator?: string): number {
  return (
    (resolvedLocator ? parseLocatorLine(resolvedLocator) : undefined) ??
    parseLocatorLine(locator) ??
    1
  );
}

export class McpMemoryGate {
  constructor(private readonly deps: McpMemoryGateDeps) {}

  async searchMemory(
    identity: McpAuditIdentity,
    input: McpSearchMemoryInput,
  ): Promise<McpSearchMemoryOutput> {
    const startedAt = Date.now();
    const { readGate, passageGate } = this.deps;

    // 1) 概念读门：仅读取已确认、有效、开放域且落在令牌域交集内的概念
    const authorizedConcepts = readGate.listAuthorizedConcepts();
    const matchedConcepts = readGate.matchAuthorizedConcepts(authorizedConcepts, input.query);

    const visibleAnchorsByDoc = this.buildVisibleAnchorsIndex(authorizedConcepts);
    const conceptCards = this.buildConceptCards(matchedConcepts);

    // 2) 原段目录门：独立检索已授权目录原段（即使概念零命中仍照常检索）
    const passageSearch = await passageGate.searchAuthorizedPassagesForMemory(
      input.query,
      MEMORY_PASSAGE_FETCH_LIMIT,
    );
    const passageStatus = passageSearch.enabled
      ? resolvePassageRouteStatus(passageSearch.recall_route, passageSearch.degraded_reason)
      : resolvePassageRouteStatus(undefined, undefined);

    const passageCards = passageSearch.items.map((item) =>
      buildPassageEvidenceCard(
        {
          document_id: item.document_id,
          relative_path: item.relative_path,
          start_line: item.start_line,
          end_line: item.end_line,
          content: item.content,
        },
        passageStatus,
        visibleAnchorsByDoc,
      ),
    );

    // 3) 确定性融合与同文档重叠证据去重
    const merged = mergeMemoryEvidenceCards({
      conceptCards,
      passageCards,
      limit: input.limit,
      upstreamPassageTruncated: passageSearch.truncated,
    });
    const overall = resolveOverallMemoryStatus(passageStatus);

    // 4) 令牌级脱敏审计：仅记录已返回可见引用 ID，零未授权计数/路径/正文泄露
    const auditRefIds = [
      ...new Set(
        merged.items.flatMap((card) =>
          card.concept_id ? [card.concept_id, card.document_id] : [card.document_id],
        ),
      ),
    ];
    const degradedTag = overall.degraded_reason ? `，降级=${overall.degraded_reason}` : "";
    this.deps.auditWriter.write(
      identity,
      "search_memory",
      startedAt,
      "ok",
      auditRefIds,
      `query="${sanitizeAuditQuerySnippet(input.query)}"，返回 ${merged.items.length}/${merged.total} 条证据卡（状态=${overall.retrieval_status}${degradedTag}）`,
    );

    return {
      items: merged.items,
      total: merged.total,
      truncated: merged.truncated,
      retrieval_status: overall.retrieval_status,
      degraded_reason: overall.degraded_reason,
      route_statuses: [CONCEPT_ROUTE_STATUS, passageStatus],
      content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
      source_type: MCP_SOURCE_TYPE_USER_NOTE,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  private buildVisibleAnchorsIndex(
    authorizedConcepts: readonly RuntimeConcept[],
  ): Map<string, VisibleConceptAnchor[]> {
    const byDoc = new Map<string, VisibleConceptAnchor[]>();
    for (const record of authorizedConcepts) {
      for (const entry of record.concept.evidence) {
        if (isEvidenceSourceExcluded(this.deps.store, entry)) {
          continue;
        }
        const projected = toMcpEvidenceItem(this.deps.store, entry);
        const line = resolveEffectiveEvidenceLine(entry.locator, projected.resolved_locator);
        const bucket = byDoc.get(entry.document_id) ?? [];
        bucket.push({
          concept_id: record.concept.id,
          concept_name: record.concept.name,
          document_id: entry.document_id,
          line,
        });
        byDoc.set(entry.document_id, bucket);
      }
    }
    return byDoc;
  }

  private buildConceptCards(matchedConcepts: readonly RuntimeConcept[]): McpMemoryEvidenceCard[] {
    const cards: McpMemoryEvidenceCard[] = [];
    for (const record of matchedConcepts) {
      for (const entry of record.concept.evidence) {
        if (isEvidenceSourceExcluded(this.deps.store, entry)) {
          continue;
        }
        const projected = toMcpEvidenceItem(this.deps.store, entry);
        const line = resolveEffectiveEvidenceLine(entry.locator, projected.resolved_locator);
        const { text: excerpt, truncated } = truncatePassageExcerpt(projected.excerpt);
        cards.push({
          recall_route: "concept",
          concept_id: record.concept.id,
          concept_name: record.concept.name,
          document_id: projected.document_id,
          relative_path: projected.relative_path,
          locator: projected.locator,
          ...(projected.resolved_locator ? { resolved_locator: projected.resolved_locator } : {}),
          start_line: line,
          end_line: line,
          excerpt,
          truncated,
          freshness: projected.freshness ?? "fresh",
          retrieval_status: "exact",
          degraded_reason: null,
          content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
          source_type: MCP_SOURCE_TYPE_USER_NOTE,
        });
      }
    }
    return cards;
  }
}
