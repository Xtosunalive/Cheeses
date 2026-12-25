import { type EvidenceWithStatus, MAX_SUMMARY_LENGTH } from "@cheeses/shared";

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
}

/**
 * v3.9 W3（ADR-129 / AC-R2-13）：只读预填待确认概念的 `draft_summary`（零落盘、零调模）。
 * - 已有非空 `existingDraftSummary` 时原样返回，绝不覆盖、绝不调用 `lookupL0`；
 * - 为空时仅挑首条可见（`source_exists && can_open_source !== false`）且含有效行号的证据，
 *   查询其原段已就绪 L0 并按 `MAX_SUMMARY_LENGTH` 安全截断；
 * - 无可见证据、无有效行号或 L0 未就绪时返回 `undefined`。
 */
export function resolveReadOnlyPendingDraftSummary(
  input: ResolvePendingDraftSummaryInput,
): string | undefined {
  if ((input.existingDraftSummary ?? "").trim().length > 0) {
    return input.existingDraftSummary;
  }
  if (!input.lookupL0) {
    return undefined;
  }
  for (const ev of input.enrichedEvidence) {
    if (!ev.source_exists || ev.can_open_source === false) {
      continue;
    }
    const lineNo = parseEvidenceStartLine(ev.locator);
    if (lineNo === null) {
      continue;
    }
    const rawL0 = input.lookupL0(ev.document_id, lineNo);
    if (typeof rawL0 !== "string") {
      return undefined;
    }
    return normalizePrefillSummary(rawL0);
  }
  return undefined;
}
