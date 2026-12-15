import type { ProblemFileItem } from "@cheeses/shared";

export interface ReassignCandidate {
  id: string;
  lineStart: number;
  lineEnd: number;
  excerpt: string;
}

export const EXTERNAL_STATUS_LABELS: Record<ProblemFileItem["external_exposure_status"], string> = {
  exposed_via_domain: "已在知识域对外开放",
  not_exposed: "仅本机",
  restricted: "受限",
};

export const ISSUE_KIND_LABELS: Record<ProblemFileItem["issues"][number], string> = {
  ingest_failure: "索引失败",
  pii: "敏感信息",
  needs_review: "引用失效",
};

export function getPrimaryIssueLine(item: ProblemFileItem): number | undefined {
  return item.pii_hits[0]?.line ?? item.needs_review_links[0]?.last_start_line;
}

export function formatProblemReason(item: ProblemFileItem): string {
  const parts: string[] = [];
  if (item.ingest_error) parts.push(`收录失败：${item.ingest_error}`);
  if (item.pii_hits.length > 0) parts.push(`检测到 ${item.pii_hits.length} 处敏感信息`);
  if (item.needs_review_links.length > 0) {
    parts.push(`${item.needs_review_links.length} 条原段关联待人工核验`);
  }
  return parts.join("；") || "需人工核查";
}

export function extractDocumentParagraphCandidates(markdown: string): ReassignCandidate[] {
  const lines = markdown.split(/\r?\n/);
  const candidates: ReassignCandidate[] = [];
  let blockStart: number | null = null;
  let buffer: string[] = [];
  let inFrontmatter = false;

  const flush = (endLine: number) => {
    if (blockStart === null || buffer.length === 0) {
      blockStart = null;
      buffer = [];
      return;
    }
    const text = buffer.join("\n").trim();
    if (text.length > 0 && !/^#{1,6}(?:\s|$)/.test(text)) {
      candidates.push({
        id: `L${blockStart}-L${endLine}`,
        lineStart: blockStart,
        lineEnd: endLine,
        excerpt: text.slice(0, 200),
      });
    }
    blockStart = null;
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") {
        inFrontmatter = false;
      }
      continue;
    }
    if (trimmed.length === 0 || /^#{1,6}(?:\s|$)/.test(trimmed)) {
      flush(i);
    } else {
      if (blockStart === null) blockStart = i + 1;
      buffer.push(line);
    }
  }
  flush(lines.length);
  return candidates;
}
