import type { PiiConfig, PiiCustomItem, PiiOrgDirectoryItem } from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";

/**
 * PII 出域守卫（ADR-051，契约 06 §2.4 / §2.2）：云端发送前按 `.cheeses/local-security.json`
 * 策略执行——4 项内置规则（api_key / cn_id_card / cn_phone / email）+ custom_items
 * （exact / regex）+ 误报白名单豁免；双模式：
 * - `redact_and_restore`：单次内存可逆占位符替换（返回 redact 后文本 + 还原映射，
 *   还原映射仅存于本次调用内存，绝不落盘/入日志）；
 * - `skip_document`：命中即标记跳过（0 出域）。
 * `enabled_for_cloud=false` 或回环 `127.0.0.1` 端点直通不拦（本地端点不出域）。
 */

/** 4 项内置规则（MIT gitleaks 密钥子集的精简版 + 中文证件/手机号 + 邮箱）。 */
const BUILTIN_PATTERNS: ReadonlyArray<{
  readonly key: keyof PiiConfig["builtin_categories"];
  readonly label: string;
  readonly placeholder: string;
  readonly regex: RegExp;
}> = [
  {
    key: "api_key",
    label: "api_key",
    placeholder: "[REDACTED_API_KEY]",
    // sk-/pk- 前缀密钥 + 常见「apikey/token/secret = 值」赋值形态
    regex:
      /\b(?:sk|pk)-[A-Za-z0-9][A-Za-z0-9_-]{8,}\b|\b[A-Za-z0-9_-]*(?:api[_-]?key|token|secret)[A-Za-z0-9_-]*\s*[=:]\s*["']?[A-Za-z0-9/+_-]{16,}["']?/gi,
  },
  {
    key: "cn_id_card",
    label: "cn_id_card",
    placeholder: "[REDACTED_ID_CARD]",
    // 18 位居民身份证（GB11643 日期段形态；校验位算法不做出域前判定，避免漏拦）
    regex: /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g,
  },
  {
    key: "cn_phone",
    label: "cn_phone",
    placeholder: "[REDACTED_PHONE]",
    regex: /\b1[3-9]\d{9}\b/g,
  },
  {
    key: "email",
    label: "email",
    placeholder: "[REDACTED_EMAIL]",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

interface PiiFinding {
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly placeholder: string;
  readonly category: string;
}

export interface PiiGuardDecision {
  /** `allow_plain` 直通；`redact` 已替换；`skip` 命中且策略为跳过。 */
  readonly action: "allow_plain" | "redact" | "skip";
  /** `redact` 模式下的替换后文本（其余为原文）。 */
  readonly text: string;
  readonly hit_count: number;
  /** 脱敏摘要（仅类别与处数，绝不含命中原文）。 */
  readonly hit_summary: string;
  /** 单次内存可逆还原映射（`redact` 模式；绝不落盘、绝不入日志/审计）。 */
  readonly restore_map: ReadonlyArray<{ readonly placeholder: string; readonly original: string }>;
}

/** 回环端点直通判定：host 为 127.0.0.1 / localhost / ::1 视为本机端点（不出域）。 */
export function isLoopbackEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function collectBuiltinFindings(text: string, config: PiiConfig): PiiFinding[] {
  const findings: PiiFinding[] = [];
  for (const rule of BUILTIN_PATTERNS) {
    if (!config.builtin_categories[rule.key]) {
      continue;
    }
    const regex = new RegExp(rule.regex.source, rule.regex.flags);
    for (const match of text.matchAll(regex)) {
      const original = match[0];
      const start = match.index;
      if (original !== undefined && start !== undefined && original.length > 0) {
        findings.push({
          start,
          end: start + original.length,
          original,
          placeholder: rule.placeholder,
          category: rule.label,
        });
      }
    }
  }
  return findings;
}

function collectCustomFindings(text: string, items: readonly PiiCustomItem[]): PiiFinding[] {
  const findings: PiiFinding[] = [];
  for (const item of items) {
    if (!item.enabled) {
      continue;
    }
    if (item.match_type === "exact") {
      let from = 0;
      while (true) {
        const idx = text.indexOf(item.pattern, from);
        if (idx === -1) break;
        findings.push({
          start: idx,
          end: idx + item.pattern.length,
          original: item.pattern,
          placeholder: item.placeholder,
          category: `custom:${item.name}`,
        });
        from = idx + item.pattern.length;
      }
    } else {
      let regex: RegExp;
      try {
        regex = new RegExp(item.pattern, "g");
      } catch {
        continue; // 防御：入庫已 422 校验，坏正则不阻断守卫
      }
      for (const match of text.matchAll(regex)) {
        const original = match[0];
        const start = match.index;
        if (original !== undefined && start !== undefined && original.length > 0) {
          findings.push({
            start,
            end: start + original.length,
            original,
            placeholder: item.placeholder,
            category: `custom:${item.name}`,
          });
        }
      }
    }
  }
  return findings;
}

export class PiiGuard {
  constructor(private readonly security: LocalSecurityManager) {}

  /**
   * 云端发送前的单次守卫判定。`restore_map` 仅在 `redact` 决策中返回且只存在于
   * 本次调用内存（调用方用完即弃，绝不持久化）。
   */
  guard(text: string, endpointBaseUrl: string): PiiGuardDecision {
    const config = this.security.getPiiConfig();
    const allowPlain: PiiGuardDecision = {
      action: "allow_plain",
      text,
      hit_count: 0,
      hit_summary: "",
      restore_map: [],
    };
    if (!config.enabled_for_cloud || isLoopbackEndpoint(endpointBaseUrl)) {
      return allowPlain;
    }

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
    const findings = [
      ...collectBuiltinFindings(text, config),
      ...collectCustomFindings(text, config.custom_items),
      ...collectCustomFindings(text, orgItems),
    ].filter((finding) => !allowlist.has(finding.original));

    if (findings.length === 0) {
      return allowPlain;
    }

    const categoryCounts = new Map<string, number>();
    for (const finding of findings) {
      categoryCounts.set(finding.category, (categoryCounts.get(finding.category) ?? 0) + 1);
    }
    const hitSummary = [...categoryCounts.entries()]
      .map(([category, count]) => `${category}×${count}`)
      .join("、");

    if (config.mode === "skip_document") {
      return {
        action: "skip",
        text,
        hit_count: findings.length,
        hit_summary: hitSummary,
        restore_map: [],
      };
    }

    // redact_and_restore：按起点排序去重叠后单次线性替换；同一占位符若命中多个不同原文，
    // 自动分配唯一序号后缀（如 [REDACTED_EMAIL_1] / [REDACTED_EMAIL_2]），确保单射可逆不串值。
    const ordered = [...findings].sort((a, b) => a.start - b.start || b.end - a.end);
    const accepted: PiiFinding[] = [];
    let cursor = 0;
    for (const finding of ordered) {
      if (finding.start < cursor) {
        continue; // 与前一命中重叠：保留更早命中的替换
      }
      accepted.push(finding);
      cursor = finding.end;
    }

    const originalsByBase = new Map<string, string[]>();
    for (const finding of accepted) {
      const list = originalsByBase.get(finding.placeholder) ?? [];
      if (!list.includes(finding.original)) {
        list.push(finding.original);
        originalsByBase.set(finding.placeholder, list);
      }
    }

    const assignedPlaceholder = (base: string, original: string): string => {
      const distinct = originalsByBase.get(base);
      if (!distinct || distinct.length <= 1) {
        return base;
      }
      const idx = distinct.indexOf(original) + 1;
      if (base.endsWith("]")) {
        return `${base.slice(0, -1)}_${idx}]`;
      }
      return `${base}_${idx}`;
    };

    const pieces: string[] = [];
    const restoreEntries = new Map<string, string>();
    cursor = 0;
    for (const finding of accepted) {
      const placeholder = assignedPlaceholder(finding.placeholder, finding.original);
      pieces.push(text.slice(cursor, finding.start), placeholder);
      cursor = finding.end;
      if (!restoreEntries.has(placeholder)) {
        restoreEntries.set(placeholder, finding.original);
      }
    }
    pieces.push(text.slice(cursor));

    const restoreMap = [...restoreEntries.entries()].map(([placeholder, original]) => ({
      placeholder,
      original,
    }));

    return {
      action: "redact",
      text: pieces.join(""),
      hit_count: accepted.length,
      hit_summary: hitSummary,
      restore_map: restoreMap,
    };
  }

  /** 按还原映射把回包文本中的占位符还原为原文（仅内存，M9 管线消费同一实现）。 */
  restore(
    redactedText: string,
    restoreMap: ReadonlyArray<{ placeholder: string; original: string }>,
  ): string {
    let output = redactedText;
    // 先长后短替换，防止短占位符前缀吞掉带序号后缀的长占位符
    const ordered = [...restoreMap].sort((a, b) => b.placeholder.length - a.placeholder.length);
    for (const entry of ordered) {
      output = output.split(entry.placeholder).join(entry.original);
    }
    return output;
  }

  /**
   * 扫描/导入期自动附加系统级只读 `PII` 标签（ADR-056，对齐 auto-ontology）：
   * - 开启时（`enabled_for_cloud=true`）按 4 项内置规则 + 自定义保护项 − 例外放行白名单
   *   检测文档正文并返回 `{ enabled: true, pii_tagged, pii_hit_summary }`；
   * - 关闭时返回 `{ enabled: false, pii_tagged: false, pii_hit_summary: "" }`，调用方跳过检测
   *   并原样保留已有 PII 标记。
   */
  inspectForTagging(text: string): {
    readonly enabled: boolean;
    readonly pii_tagged: boolean;
    readonly pii_hit_summary: string;
  } {
    const config = this.security.getPiiConfig();
    if (!config.enabled_for_cloud) {
      return { enabled: false, pii_tagged: false, pii_hit_summary: "" };
    }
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
    const findings = [
      ...collectBuiltinFindings(text, config),
      ...collectCustomFindings(text, config.custom_items),
      ...collectCustomFindings(text, orgItems),
    ].filter((finding) => !allowlist.has(finding.original));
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

  /**
   * ⌘K 搜索片段展示脱敏（ADR-056）：对已带 `pii_tagged=true` 标记文档的命中片段，
   * 始终用占位符隐去敏感值原文（即便总开关后续关闭，既有 PII 标记仍保持摘要遮蔽）。
   */
  maskForDisplay(text: string): string {
    const config = this.security.getPiiConfig();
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
    const findings = [
      ...collectBuiltinFindings(text, config),
      ...collectCustomFindings(text, config.custom_items),
      ...collectCustomFindings(text, orgItems),
    ].filter((finding) => !allowlist.has(finding.original));
    if (findings.length === 0) {
      return text;
    }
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
  findLineHits(text: string): Array<{ line: number; preview: string }> {
    const masked = this.maskForDisplay(text);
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
}
