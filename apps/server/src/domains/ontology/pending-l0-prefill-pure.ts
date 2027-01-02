import {
  type EvidenceWithStatus,
  MAX_SUMMARY_LENGTH,
  extractFirstSentenceFallback,
} from "@cheeses/shared";

const EVIDENCE_LOCATOR_RE = /^L?(\d+)(?:-L?\d+)?$/i;

/**
 * 解析证据 `locator` 中的起始 1-based 行号（兼容 `L12`、`l12`、`L12-L20`、`12`、`12-20`）。
 * 非法格式或行号 `< 1` 返回 `null`。
 */
export function parseEvidenceStartLine(locator: string): number | null {
  const match = EVIDENCE_LOCATOR_RE.exec(locator.trim());
  if (!match?.[1]) {
    return null;
  }
  const line = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(line) || line < 1) {
    return null;
  }
  return line;
}

function normalizePrefillSummary(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_SUMMARY_LENGTH) {
    return trimmed;
  }
  return chars.slice(0, MAX_SUMMARY_LENGTH).join("").trimEnd();
}

export interface ResolvePendingDraftSummaryInput {
  readonly existingDraftSummary?: string;
  readonly enrichedEvidence: readonly EvidenceWithStatus[];
  readonly lookupL0?: (documentId: string, lineNo: number) => string | null;
  readonly isEvidenceExcluded?: (ev: EvidenceWithStatus) => boolean;
}

/**
 * v3.9 W3（ADR-129 / AC-R2-13）+ v3.16 W2（AC-R2-14）：只读预填待确认概念的 `draft_summary`（零落盘、零调模）。
 * - 已有非空 `existingDraftSummary` 时原样返回，绝不覆盖、绝不调用 `lookupL0`；
 * - 仅从可见且未被排除的证据中选取：优先查询首条含有效行号证据的已就绪 L0 摘要；
 * - 无 L0 或 L0 未就绪时，无模型兜底按顺序提取首条可见非排除摘录的首句（`extractFirstSentenceFallback`）；
 * - 均为空时返回 `undefined`。
 */
export function resolveReadOnlyPendingDraftSummary(
  input: ResolvePendingDraftSummaryInput,
): string | undefined {
  if ((input.existingDraftSummary ?? "").trim().length > 0) {
    return input.existingDraftSummary;
  }
  const eligibleEvidence = input.enrichedEvidence.filter(
    (ev) => ev.source_exists && ev.can_open_source !== false && !input.isEvidenceExcluded?.(ev),
  );
  if (eligibleEvidence.length === 0) {
    return undefined;
  }
  if (input.lookupL0) {
    const firstWithLine = eligibleEvidence.find(
      (ev) => parseEvidenceStartLine(ev.locator) !== null,
    );
    if (firstWithLine) {
      const lineNo = parseEvidenceStartLine(firstWithLine.locator);
      if (lineNo !== null) {
        const rawL0 = input.lookupL0(firstWithLine.document_id, lineNo);
        const normalizedL0 = typeof rawL0 === "string" ? normalizePrefillSummary(rawL0) : undefined;
        if (normalizedL0) {
          return normalizedL0;
        }
      }
    }
  }
  for (const ev of eligibleEvidence) {
    const fallback = extractFirstSentenceFallback(ev.excerpt);
    if (fallback.length > 0) {
      return fallback;
    }
  }
  return undefined;
}
