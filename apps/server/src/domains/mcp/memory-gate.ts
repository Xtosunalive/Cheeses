import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpMemoryRouteStatus,
  type McpSearchMemoryInput,
  type McpSearchMemoryOutput,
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
  type MemoryEvidenceCardCandidate,
  type VisibleConceptAnchor,
  buildPassageEvidenceCard,
  formatMemoryAuditSummary,
  mergeMemoryEvidenceCards,
  parseEvidenceLineSpan,
  resolveOverallMemoryStatus,
  resolvePassageRouteStatus,
} from "./memory-gate-pure.js";
import type { McpPassageGate } from "./passage-gate.js";
import type { McpReadGate } from "./read-gate.js";

/**
 * v3.15（ADR-135 / AC-R10-19 / UI-R10-06）：`search_memory` 只读证据记忆编排门。
 * - 先分别过既有概念读门（`McpReadGate`）与原段目录门（`McpPassageGate`），绝不直连存储绕过门禁；
 * - 概念证据优先，其后补充已授权原段（同文档行区间重叠去重，绝不整篇去重）；
 * - 原段仅复用经概念读门校验且当前文档仍 `fresh` 锚定的可见概念归属，否则 `concept_id / concept_name` 均为 `null`；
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

    // 4) 令牌级脱敏审计：仅记录已返回可见引用 ID，零未授权计数/路径/正文/英文枚举码泄露
    const auditRefIds = [
      ...new Set(
        merged.items.flatMap((card) =>
          card.concept_id ? [card.concept_id, card.document_id] : [card.document_id],
        ),
      ),
    ];
    this.deps.auditWriter.write(
      identity,
      "search_memory",
      startedAt,
      "ok",
      auditRefIds,
      formatMemoryAuditSummary({
        querySnippet: sanitizeAuditQuerySnippet(input.query),
        returnedCount: merged.items.length,
        totalCount: merged.total,
        retrievalStatus: overall.retrieval_status,
        degradedReason: overall.degraded_reason,
      }),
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
        // 仅鲜度为 fresh 且具备有效行区间的证据可参与当前原段归属复用；
        // source_changed / source_deleted 或无法解析行号时严禁拿过期行号误归属新正文。
        if ((projected.freshness ?? "fresh") !== "fresh") {
          continue;
        }
        const span = parseEvidenceLineSpan(entry.locator, projected.resolved_locator);
        if (!span) {
          continue;
        }
        const bucket = byDoc.get(entry.document_id) ?? [];
        bucket.push({
          concept_id: record.concept.id,
          concept_name: record.concept.name,
          document_id: entry.document_id,
          start_line: span.start_line,
          end_line: span.end_line,
        });
        byDoc.set(entry.document_id, bucket);
      }
    }
    return byDoc;
  }

  private buildConceptCards(
    matchedConcepts: readonly RuntimeConcept[],
  ): MemoryEvidenceCardCandidate[] {
    const candidates: MemoryEvidenceCardCandidate[] = [];
    for (const record of matchedConcepts) {
      for (const entry of record.concept.evidence) {
        if (isEvidenceSourceExcluded(this.deps.store, entry)) {
          continue;
        }
        const projected = toMcpEvidenceItem(this.deps.store, entry);
        const freshness = projected.freshness ?? "fresh";
        const span = parseEvidenceLineSpan(entry.locator, projected.resolved_locator);
        const { text: excerpt, truncated } = truncatePassageExcerpt(projected.excerpt);
        candidates.push({
          card: {
            recall_route: "concept",
            concept_id: record.concept.id,
            concept_name: record.concept.name,
            document_id: projected.document_id,
            relative_path: projected.relative_path,
            locator: projected.locator,
            ...(projected.resolved_locator ? { resolved_locator: projected.resolved_locator } : {}),
            start_line: span?.start_line ?? 1,
            end_line: span?.end_line ?? 1,
            excerpt,
            truncated,
            freshness,
            retrieval_status: "exact",
            degraded_reason: null,
            content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
            source_type: MCP_SOURCE_TYPE_USER_NOTE,
          },
          dedupSpan:
            freshness === "fresh" && span !== null
              ? {
                  document_id: projected.document_id,
                  start_line: span.start_line,
                  end_line: span.end_line,
                }
              : null,
        });
      }
    }
    return candidates;
  }
}
