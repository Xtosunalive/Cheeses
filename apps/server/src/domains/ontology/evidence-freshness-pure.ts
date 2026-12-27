import type { Evidence, EvidenceDriftDiff, EvidenceFreshnessStatus } from "@cheeses/shared";

/**
 * v3.11 / v3.14（ADR-133 / ADR-134）：概念来源证据确定性鲜度与读时内容寻址纯函数（零 SQLite、零磁盘 I/O）。
 * 基于既有 `Evidence`（`content_hash / locator / excerpt`）与当前文档状态/行内容计算：
 * - `source_deleted`：原文档不存在或已卸载；
 * - `fresh`：文档 `content_hash` 相同（O(1) 短路），或文档变更后经三级严格唯一匹配唯一锚定到新行号（输出 `resolvedLocator`）；
 * - `source_changed`：文档已改写且未找到唯一原句（0 命中或 >=2 重复命中，绝不用最近行猜测）。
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

function collectMatchingLineNumbers(
  docLines: readonly string[],
  predicate: (line: string) => boolean,
): number[] {
  const hits: number[] = [];
  for (let i = 0; i < docLines.length; i++) {
    if (predicate(docLines[i] ?? "")) {
      hits.push(i + 1);
    }
  }
  return hits;
}

function countSubstringOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let position = haystack.indexOf(needle);
  while (position !== -1) {
    count++;
    position = haystack.indexOf(needle, position + 1);
  }
  return count;
}

function collectSubstringMatches(
  docLines: readonly string[],
  needle: string,
  normalize?: (line: string) => string,
): { lineNumbers: number[]; repeated: boolean } {
  const lineNumbers: number[] = [];
  let repeated = false;
  for (let i = 0; i < docLines.length; i++) {
    const line = normalize ? normalize(docLines[i] ?? "") : (docLines[i] ?? "");
    const occurrences = countSubstringOccurrences(line, needle);
    if (occurrences >= 2) repeated = true;
    if (occurrences > 0) lineNumbers.push(i + 1);
  }
  return { lineNumbers, repeated };
}

function buildSourceChangedDiff(
  evidence: Evidence,
  relPath: string,
  docContentHash: string | undefined,
  docLines: readonly string[],
): EvidenceDriftDiff {
  const lineNo = parseLocatorLineNo(evidence.locator);
  const refLineNo =
    lineNo !== null && lineNo >= 1 && lineNo <= docLines.length
      ? lineNo
      : docLines.length > 0
        ? Math.min(lineNo ?? 1, docLines.length)
        : null;
  const currentLocator = refLineNo !== null ? `L${refLineNo}` : null;
  const currentExcerpt = refLineNo !== null ? (docLines[refLineNo - 1] ?? "") : null;
  return {
    document_id: evidence.document_id,
    relative_path: relPath,
    locator: evidence.locator,
    status: "source_changed",
    stored_excerpt: evidence.excerpt,
    current_excerpt: currentExcerpt,
    current_locator: currentLocator,
    current_content_hash: docContentHash ?? null,
  };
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
  readonly resolvedLocator?: string;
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
    return { status: "fresh", resolvedLocator: evidence.locator };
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

  const raw = evidence.excerpt.trim();
  if (raw.length === 0) {
    return {
      status: "source_changed",
      diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
    };
  }

  const needle =
    raw.length >= 295 && (raw.endsWith("...") || raw.endsWith("…"))
      ? raw.replace(/(?:\.\.\.|…)$/, "").trim()
      : raw;
  if (needle.length === 0) {
    return {
      status: "source_changed",
      diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
    };
  }

  // Level 1（整行精确唯一）
  const level1Hits = collectMatchingLineNumbers(docLines, (line) => line.trim() === raw);
  if (level1Hits.length === 1) {
    return { status: "fresh", resolvedLocator: `L${level1Hits[0]}` };
  }
  if (level1Hits.length >= 2) {
    return {
      status: "source_changed",
      diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
    };
  }

  // Level 2（精确子串 / 去 300 字合成省略号前缀唯一）
  const level2 = collectSubstringMatches(docLines, needle);
  if (level2.repeated) {
    return {
      status: "source_changed",
      diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
    };
  }
  if (level2.lineNumbers.length === 1) {
    return { status: "fresh", resolvedLocator: `L${level2.lineNumbers[0]}` };
  }
  if (level2.lineNumbers.length >= 2) {
    return {
      status: "source_changed",
      diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
    };
  }

  // Level 3（规范化空白子串唯一）
  const normNeedle = normalizeLineForCompare(needle);
  if (normNeedle.length > 0) {
    const level3 = collectSubstringMatches(docLines, normNeedle, normalizeLineForCompare);
    if (level3.repeated || level3.lineNumbers.length >= 2) {
      return {
        status: "source_changed",
        diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
      };
    }
    if (level3.lineNumbers.length === 1) {
      return { status: "fresh", resolvedLocator: `L${level3.lineNumbers[0]}` };
    }
  }

  return {
    status: "source_changed",
    diff: buildSourceChangedDiff(evidence, relPath, docContentHash, docLines),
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
