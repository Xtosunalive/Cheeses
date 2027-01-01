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

export interface ParsedLineSpan {
  readonly start_line: number;
  readonly end_line: number;
}

export interface MemoryLineSpan extends ParsedLineSpan {
  readonly document_id: string;
}

export interface VisibleConceptAnchor extends MemoryLineSpan {
  readonly concept_id: string;
  readonly concept_name: string;
}

export interface MemoryEvidenceCardCandidate {
  readonly card: McpMemoryEvidenceCard;
  /**
   * 仅当概念证据处于 `fresh` 且解析出有效行区间时非空；
   * `source_changed` / `source_deleted` 或无法解析为行号区间的 locator 必须为 `null`，
   * 避免过期行号或兜底行号误吞当前文档的有效原段或互相折叠。
   */
  readonly dedupSpan: MemoryLineSpan | null;
}

export interface MemoryPassageCandidate {
  readonly document_id: string;
  readonly relative_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly content: string;
}

const SINGLE_LINE_LOCATOR_PATTERN = /^L?(\d+)$/i;
const RANGE_LINE_LOCATOR_PATTERN = /^L?(\d+)\s*[-–—]\s*L?(\d+)$/i;

function parseSingleOrRangeLocator(raw?: string | null): ParsedLineSpan | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const single = SINGLE_LINE_LOCATOR_PATTERN.exec(trimmed);
  if (single) {
    const line = Number(single[1]);
    return Number.isSafeInteger(line) && line >= 1 ? { start_line: line, end_line: line } : null;
  }
  const range = RANGE_LINE_LOCATOR_PATTERN.exec(trimmed);
  if (range) {
    const start = Number(range[1]);
    const end = Number(range[2]);
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start
      ? { start_line: start, end_line: end }
      : null;
  }
  return null;
}

/**
 * 解析证据定位器的有效行区间（优先消费读时锚定后的 `resolvedLocator`）：
 * 支持单行（`L3` / `3`）与行范围（`L3-L5` / `L3-5` / `3-5`），无法解析或倒挂区间返回 `null`。
 */
export function parseEvidenceLineSpan(
  locator: string,
  resolvedLocator?: string,
): ParsedLineSpan | null {
  return parseSingleOrRangeLocator(resolvedLocator) ?? parseSingleOrRangeLocator(locator);
}

const RETRIEVAL_STATUS_LABELS: Record<McpMemoryRetrievalStatus, string> = {
  exact: "精准",
  exact_and_semantic: "精准+语义",
  degraded: "已降级",
};

const DEGRADED_REASON_LABELS: Record<PassageSearchDegradedReason, string> = {
  embedding_not_configured: "未配置向量模型",
  embedding_not_enabled: "向量索引未启用",
  embedding_endpoint_unreachable: "向量服务不可达",
  embedding_endpoint_timeout: "向量服务超时",
  embedding_endpoint_error: "向量服务异常",
  embedding_pii_blocked: "隐私拦截",
};

/** 面向设置页调用记录的纯中文脱敏摘要（零英文下划线内部枚举码）。 */
export function formatMemoryAuditSummary(input: {
  readonly querySnippet: string;
  readonly returnedCount: number;
  readonly totalCount: number;
  readonly retrievalStatus: McpMemoryRetrievalStatus;
  readonly degradedReason: PassageSearchDegradedReason | null;
}): string {
  const statusLabel = RETRIEVAL_STATUS_LABELS[input.retrievalStatus];
  const degradedSuffix = input.degradedReason
    ? `，原因：${DEGRADED_REASON_LABELS[input.degradedReason]}`
    : "";
  return `关键词「${input.querySnippet}」，返回 ${input.returnedCount}/${input.totalCount} 条证据卡（${statusLabel}${degradedSuffix}）`;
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

export function spansOverlapInDocument(a: MemoryLineSpan, b: MemoryLineSpan): boolean {
  return (
    a.document_id === b.document_id && a.start_line <= b.end_line && b.start_line <= a.end_line
  );
}

/**
 * 为已授权原段解析可见概念归属：仅复用已通过概念读门、当前文档 `fresh` 且行区间与原段
 * `[start_line, end_line]` 相交的已确认证据归属；无匹配返回 `null`（不按同文档或关键词推断）。
 */
export function resolveVisibleConceptAttributionForPassage(
  passage: MemoryLineSpan,
  visibleAnchorsByDoc: ReadonlyMap<string, readonly VisibleConceptAnchor[]>,
): { readonly concept_id: string; readonly concept_name: string } | null {
  const anchors = visibleAnchorsByDoc.get(passage.document_id);
  if (!anchors || anchors.length === 0) {
    return null;
  }
  let best: VisibleConceptAnchor | null = null;
  for (const anchor of anchors) {
    if (!spansOverlapInDocument(anchor, passage)) {
      continue;
    }
    if (
      best === null ||
      anchor.start_line < best.start_line ||
      (anchor.start_line === best.start_line && anchor.end_line < best.end_line) ||
      (anchor.start_line === best.start_line &&
        anchor.end_line === best.end_line &&
        anchor.concept_name.localeCompare(best.concept_name) < 0) ||
      (anchor.start_line === best.start_line &&
        anchor.end_line === best.end_line &&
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
 * 1. 先逐条收编概念证据卡（仅 `dedupSpan !== null` 的 `fresh` 有效行区间参与同文档重叠去重，
 *    `source_changed` / 非行号定位不占位也不互相折叠）；
 * 2. 再逐条补入授权原段卡（仅跳过与已收编有效行区间重叠者，保留同文档不同行的独立原段）；
 * 3. 按 `limit`（1–20）截断并计算诚实 `total` 与 `truncated`。
 */
export function mergeMemoryEvidenceCards(input: {
  readonly conceptCards: readonly MemoryEvidenceCardCandidate[];
  readonly passageCards: readonly McpMemoryEvidenceCard[];
  readonly limit: number;
  readonly upstreamPassageTruncated: boolean;
}): {
  readonly items: McpMemoryEvidenceCard[];
  readonly total: number;
  readonly truncated: boolean;
} {
  const merged: McpMemoryEvidenceCard[] = [];
  const acceptedSpansByDoc = new Map<string, MemoryLineSpan[]>();

  const tryPush = (card: McpMemoryEvidenceCard, dedupSpan: MemoryLineSpan | null) => {
    if (dedupSpan !== null) {
      const docSpans = acceptedSpansByDoc.get(dedupSpan.document_id) ?? [];
      if (docSpans.some((existing) => spansOverlapInDocument(existing, dedupSpan))) {
        return;
      }
      docSpans.push(dedupSpan);
      acceptedSpansByDoc.set(dedupSpan.document_id, docSpans);
    }
    merged.push(card);
  };

  for (const candidate of input.conceptCards) {
    tryPush(candidate.card, candidate.dedupSpan);
  }
  for (const card of input.passageCards) {
    tryPush(card, {
      document_id: card.document_id,
      start_line: card.start_line,
      end_line: card.end_line,
    });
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
