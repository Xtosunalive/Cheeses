import type { PiiConfig, PiiCustomItem, PiiOrgDirectoryItem } from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { type PiiFinding, collectBuiltinFindings, collectCustomFindings } from "./pii-guard.js";

/**
 * PII 展示侧投影（自 `pii-guard.ts` 拆出以守单文件红线）：⌘K 摘要遮蔽、PII 标记
 * 检测与行级命中（v3.6 M36）。输入均为调用方已核验的文本；无副作用。
 */

function activeFindings(text: string, config: PiiConfig): readonly PiiFinding[] {
  const allowlist = new Set(config.allowlist);
  const orgItems: readonly PiiCustomItem[] = (config.org_directory_items ?? []).map(
    (item: PiiOrgDirectoryItem) => ({
      id: item.id,
      name: item.name,
      match_type: item.match_type,
      pattern: item.pattern,
      placeholder: item.placeholder,
      enabled: item.enabled,
    }),
  );
  return [
    ...collectBuiltinFindings(text, config),
    ...collectCustomFindings(text, config.custom_items),
    ...collectCustomFindings(text, orgItems),
  ].filter((finding) => !allowlist.has(finding.original));
}

/** 开启时按内置+自定义−白名单检测正文并返回命中摘要；关闭时调用方跳过检测。 */
export function inspectForTagging(
  security: LocalSecurityManager,
  text: string,
): { enabled: boolean; pii_tagged: boolean; pii_hit_summary: string } {
  const config = security.getPiiConfig();
  if (!config.enabled_for_cloud) {
    return { enabled: false, pii_tagged: false, pii_hit_summary: "" };
  }
  const findings = activeFindings(text, config);
  if (findings.length === 0) {
    return { enabled: true, pii_tagged: false, pii_hit_summary: "" };
  }
  const categoryCounts = new Map<string, number>();
  for (const finding of findings) {
    categoryCounts.set(finding.category, (categoryCounts.get(finding.category) ?? 0) + 1);
  }
  const hitSummary = [...categoryCounts.entries()]
    .map(([category, count]) => `${category}×${count}`)
    .join("、");
  return { enabled: true, pii_tagged: true, pii_hit_summary: hitSummary };
}

/** ⌘K 搜索片段展示脱敏：占位符隐去敏感值原文（即便总开关关闭既有标记仍遮蔽）。 */
export function maskForDisplay(security: LocalSecurityManager, text: string): string {
  const config = security.getPiiConfig();
  const findings = activeFindings(text, config);
  if (findings.length === 0) return text;
  const ordered = [...findings].sort((a, b) => a.start - b.start || b.end - a.end);
  const pieces: string[] = [];
  let cursor = 0;
  for (const finding of ordered) {
    if (finding.start < cursor) continue;
    pieces.push(text.slice(cursor, finding.start), finding.placeholder);
    cursor = finding.end;
  }
  pieces.push(text.slice(cursor));
  return pieces.join("");
}

/** 按行实时计算 PII 命中行号与脱敏预览（v3.6 M36 问题文件直达原段）。 */
export function findLineHits(
  security: LocalSecurityManager,
  text: string,
): Array<{ line: number; preview: string }> {
  const masked = maskForDisplay(security, text);
  if (masked === text) return [];
  const origLines = text.replace(/\r\n/g, "\n").split("\n");
  const maskedLines = masked.replace(/\r\n/g, "\n").split("\n");
  const hits: Array<{ line: number; preview: string }> = [];
  for (let i = 0; i < origLines.length; i++) {
    if (origLines[i] !== maskedLines[i]) {
      hits.push({ line: i + 1, preview: (maskedLines[i] ?? "").trim().slice(0, 120) });
    }
  }
  return hits;
}
