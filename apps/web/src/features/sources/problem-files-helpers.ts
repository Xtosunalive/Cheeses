import type { ProblemFileItem } from "@cheeses/shared";

export const EXTERNAL_STATUS_LABELS: Record<ProblemFileItem["external_exposure_status"], string> = {
  exposed_via_domain: "已在知识域对外开放",
  not_exposed: "仅本机",
  restricted: "受限",
};

export const ISSUE_KIND_LABELS: Record<ProblemFileItem["issues"][number], string> = {
  ingest_failure: "索引失败",
  pii: "敏感信息",
};

export function getPrimaryIssueLine(item: ProblemFileItem): number | undefined {
  return item.readable ? item.pii_hits[0]?.line : undefined;
}

export function formatProblemReason(item: ProblemFileItem): string {
  const parts: string[] = [];
  if (item.ingest_error) parts.push(`收录失败：${item.ingest_error}`);
  if (item.pii_hits.length > 0) parts.push(`检测到 ${item.pii_hits.length} 处敏感信息`);
  return parts.join("；") || "需人工核查";
}
