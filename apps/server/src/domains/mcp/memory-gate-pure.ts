import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpMemoryEvidenceCard,
  type McpMemoryRetrievalStatus,
  type McpMemoryRouteStatus,
  type PassageRecallRoute,
  type PassageSearchDegradedReason,
} from "@cheeses/shared";
import { truncatePassageExcerpt } from "./gate-shared.js";

/**
 * v3.15（ADR-135 / AC-R10-19）：`search_memory` 证据记忆只读编排纯函数（零存储、零 I/O）：
 * - 确定性组合排序：已授权概念证据优先，其后补已授权原段证据；
 * - 同文档重叠证据去重：按 `[start_line, end_line]` 区间相交去重，绝不整篇去重；
 * - 原段概念归属复用：仅当存在经概念读门校验的可见、已确认证据落在原段行区间内时复用，
 *   否则 `concept_id` / `concept_name` 均为 `null`，严禁按同文档或关键词推断；
 * - 降级状态映射：`degraded_reason` 仅在降级时非空并与路由同层透出。
 */

export interface VisibleConceptAnchor {
  readonly concept_id: string;
  readonly concept_name: string;
  readonly document_id: string;
  readonly line: number;
}

export interface MemoryPassageCandidate {
  readonly document_id: string;
  readonly relative_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly content: string;
}

interface LineSpan {
  readonly document_id: string;
  readonly start_line: number;
  readonly end_line: number;
}

export function resolvePassageRouteStatus(
  recallRoute?: PassageRecallRoute,
  degradedReason?: PassageSearchDegradedReason,
): McpMemoryRouteStatus {
  if (degradedReason !== undefined) {
    return {
      recall_route: "passage",
      retrieval_status: "degraded",
      degraded_reason: degradedReason,
    };
  }
  if (recallRoute === "hybrid_semantic") {
    return {
      recall_route: "passage",
      retrieval_status: "exact_and_semantic",
      degraded_reason: null,
    };
  }
  return {
    recall_route: "passage",
    retrieval_status: "exact",
    degraded_reason: null,
  };
}

export function resolveOverallMemoryStatus(passageStatus: McpMemoryRouteStatus): {
  readonly retrieval_status: McpMemoryRetrievalStatus;
  readonly degraded_reason: PassageSearchDegradedReason | null;
} {
  return {
    retrieval_status: passageStatus.retrieval_status,
    degraded_reason: passageStatus.degraded_reason,
  };
}

export function spansOverlapInDocument(a: LineSpan, b: LineSpan): boolean {
  return (
    a.document_id === b.document_id && a.start_line <= b.end_line && b.start_line <= a.end_line
  );
}

/**
 * 为已授权原段解析可见概念归属：仅复用已通过概念读门且行号落在原段 `[start_line, end_line]`
 * 区间内的已确认证据归属；无匹配返回 `null`（不按同文档或关键词推断）。
 */
export function resolveVisibleConceptAttributionForPassage(
  passage: { readonly document_id: string; readonly start_line: number; readonly end_line: number },
  visibleAnchorsByDoc: ReadonlyMap<string, readonly VisibleConceptAnchor[]>,
): { readonly concept_id: string; readonly concept_name: string } | null {
  const anchors = visibleAnchorsByDoc.get(passage.document_id);
  if (!anchors || anchors.length === 0) {
    return null;
  }
  let best: VisibleConceptAnchor | null = null;
  for (const anchor of anchors) {
    if (anchor.line < passage.start_line || anchor.line > passage.end_line) {
      continue;
    }
    if (
      best === null ||
      anchor.line < best.line ||
      (anchor.line === best.line && anchor.concept_name.localeCompare(best.concept_name) < 0) ||
      (anchor.line === best.line &&
        anchor.concept_name === best.concept_name &&
        anchor.concept_id < best.concept_id)
    ) {
      best = anchor;
    }
  }
  return best ? { concept_id: best.concept_id, concept_name: best.concept_name } : null;
}

function formatPassageLocator(startLine: number, endLine: number): string {
  return endLine > startLine ? `L${startLine}-L${endLine}` : `L${startLine}`;
}

export function buildPassageEvidenceCard(
  passage: MemoryPassageCandidate,
  passageStatus: McpMemoryRouteStatus,
  visibleAnchorsByDoc: ReadonlyMap<string, readonly VisibleConceptAnchor[]>,
): McpMemoryEvidenceCard {
  const attribution = resolveVisibleConceptAttributionForPassage(passage, visibleAnchorsByDoc);
  const { text: excerpt, truncated } = truncatePassageExcerpt(passage.content);
  return {
    recall_route: "passage",
    concept_id: attribution ? attribution.concept_id : null,
    concept_name: attribution ? attribution.concept_name : null,
    document_id: passage.document_id,
    relative_path: passage.relative_path,
    locator: formatPassageLocator(passage.start_line, passage.end_line),
    start_line: passage.start_line,
    end_line: passage.end_line,
    excerpt,
    truncated,
    freshness: "fresh",
    retrieval_status: passageStatus.retrieval_status,
    degraded_reason: passageStatus.degraded_reason,
    content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
    source_type: MCP_SOURCE_TYPE_USER_NOTE,
  };
}

/**
 * 确定性合并概念证据卡与授权原段卡：
 * 1. 先逐条收编概念证据卡（同文档行区间重叠去重，保留靠前的更高排序概念证据）；
 * 2. 再逐条补入授权原段卡（仅跳过与已收编证据行区间重叠者，保留同文档不同行的独立原段）；
 * 3. 按 `limit`（1–20）截断并计算诚实 `total` 与 `truncated`。
 */
export function mergeMemoryEvidenceCards(input: {
  readonly conceptCards: readonly McpMemoryEvidenceCard[];
  readonly passageCards: readonly McpMemoryEvidenceCard[];
  readonly limit: number;
  readonly upstreamPassageTruncated: boolean;
}): {
  readonly items: McpMemoryEvidenceCard[];
  readonly total: number;
  readonly truncated: boolean;
} {
  const merged: McpMemoryEvidenceCard[] = [];
  const acceptedSpansByDoc = new Map<string, LineSpan[]>();

  const tryPush = (card: McpMemoryEvidenceCard) => {
    const docSpans = acceptedSpansByDoc.get(card.document_id) ?? [];
    const span: LineSpan = {
      document_id: card.document_id,
      start_line: card.start_line,
      end_line: card.end_line,
    };
    if (docSpans.some((existing) => spansOverlapInDocument(existing, span))) {
      return;
    }
    docSpans.push(span);
    acceptedSpansByDoc.set(card.document_id, docSpans);
    merged.push(card);
  };

  for (const card of input.conceptCards) {
    tryPush(card);
  }
  for (const card of input.passageCards) {
    tryPush(card);
  }

  const boundedLimit = Math.max(1, Math.min(20, input.limit));
  const items = merged.slice(0, boundedLimit);
  const truncated =
    items.length < merged.length ||
    input.upstreamPassageTruncated ||
    items.some((card) => card.truncated);

  return {
    items,
    total: merged.length,
    truncated,
  };
}
