import type { Evidence, EvidenceDriftDiff, EvidenceFreshnessStatus } from "@cheeses/shared";

/**
 * v3.11（ADR-133 / AC-R6-06）：概念来源证据确定性鲜度纯函数（零 SQLite、零磁盘 I/O）。
 * 基于既有 `Evidence`（`content_hash / locator / excerpt`）与当前文档状态/行内容计算：
 * - `source_deleted`：原文档不存在或已卸载；
 * - `fresh`：文档 `content_hash` 相同，或文档虽改过但原行号处仍包含原摘录内容；
 * - `source_changed`：文档已改写且原行内容发生变化（或原摘录已平移至其他行号）。
 */

export function parseLocatorLineNo(locator: string): number | null {
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

function normalizeLineForCompare(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

export interface EvaluateEvidenceFreshnessInput {
  readonly evidence: Evidence;
  readonly docExists: boolean;
  readonly docRelativePath?: string;
  readonly docContentHash?: string;
  readonly docLines?: readonly string[];
}

export interface EvaluatedEvidenceFreshness {
  readonly status: EvidenceFreshnessStatus;
  readonly diff?: EvidenceDriftDiff;
}

export function evaluateEvidenceFreshnessPure(
  input: EvaluateEvidenceFreshnessInput,
): EvaluatedEvidenceFreshness {
  const { evidence, docExists, docRelativePath, docContentHash, docLines } = input;
  const relPath = docRelativePath ?? evidence.relative_path;

  if (!docExists) {
    return {
      status: "source_deleted",
      diff: {
        document_id: evidence.document_id,
        relative_path: relPath,
        locator: evidence.locator,
        status: "source_deleted",
        stored_excerpt: evidence.excerpt,
        current_excerpt: null,
        current_locator: null,
        current_content_hash: null,
      },
    };
  }

  if (docContentHash && docContentHash === evidence.content_hash) {
    return { status: "fresh" };
  }

  if (!docLines) {
    return {
      status: "source_changed",
      diff: {
        document_id: evidence.document_id,
        relative_path: relPath,
        locator: evidence.locator,
        status: "source_changed",
        stored_excerpt: evidence.excerpt,
        current_excerpt: null,
        current_locator: evidence.locator,
        current_content_hash: docContentHash ?? null,
      },
    };
  }

  const lineNo = parseLocatorLineNo(evidence.locator);
  const storedNorm = normalizeLineForCompare(evidence.excerpt);
  const currentLineAtLocator =
    lineNo !== null && lineNo >= 1 && lineNo <= docLines.length
      ? (docLines[lineNo - 1] ?? "")
      : null;

  if (
    currentLineAtLocator !== null &&
    storedNorm.length > 0 &&
    normalizeLineForCompare(currentLineAtLocator).includes(storedNorm)
  ) {
    return { status: "fresh" };
  }

  // 检查是否仅发生行号平移（全文精确包含原摘录的唯一或最近行）
  let shiftedLineNo: number | null = null;
  if (storedNorm.length > 0) {
    let bestDist = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < docLines.length; i++) {
      const candidate = docLines[i] ?? "";
      if (!normalizeLineForCompare(candidate).includes(storedNorm)) continue;
      const dist = lineNo !== null ? Math.abs(i + 1 - lineNo) : i;
      if (dist < bestDist) {
        bestDist = dist;
        shiftedLineNo = i + 1;
      }
    }
  }

  const resolvedLocator =
    shiftedLineNo !== null
      ? `L${shiftedLineNo}`
      : currentLineAtLocator !== null && lineNo !== null
        ? `L${lineNo}`
        : docLines.length > 0
          ? `L${Math.min(lineNo ?? 1, docLines.length)}`
          : null;
  const resolvedExcerpt =
    shiftedLineNo !== null
      ? (docLines[shiftedLineNo - 1] ?? "")
      : currentLineAtLocator !== null
        ? currentLineAtLocator
        : resolvedLocator !== null
          ? (docLines[(parseLocatorLineNo(resolvedLocator) ?? 1) - 1] ?? "")
          : null;

  return {
    status: "source_changed",
    diff: {
      document_id: evidence.document_id,
      relative_path: relPath,
      locator: evidence.locator,
      status: "source_changed",
      stored_excerpt: evidence.excerpt,
      current_excerpt: resolvedExcerpt,
      current_locator: resolvedLocator,
      current_content_hash: docContentHash ?? null,
    },
  };
}

/** 聚合概念多条证据的鲜度状态：source_deleted > source_changed > fresh。 */
export function aggregateConceptFreshness(
  statuses: readonly EvidenceFreshnessStatus[],
): EvidenceFreshnessStatus {
  if (statuses.includes("source_deleted")) return "source_deleted";
  if (statuses.includes("source_changed")) return "source_changed";
  return "fresh";
}
