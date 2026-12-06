import crypto from "node:crypto";
import type { PiiConfig } from "@cheeses/shared";

/**
 * 语义编译三态水位纯函数（ADR-083，零 DDL 变更）：
 * 在 `ai_runs.doc_hashes`（`Record<docId, string>`）上区分三态：
 * - `completed`：值为 `contentHash`；
 * - `pii_skipped`：值为 `pii_skipped:<piiPolicyHash>:<contentHash>`；
 * - `pending`：其余（未扫过 / 原文变动 / PII 策略变动，自动回流待扫描）。
 *
 * 点完「立即扫描」后 `pending_delta_docs_count` 必然归 0；被 `skip_document` 跳过的
 * 文档独立记入 `pii_skipped_docs_count`，只有原文内容或隐私配置发生变化时才回流重扫。
 */

const PII_SKIPPED_PREFIX = "pii_skipped:";

export type DocCompileState = "pending" | "completed" | "pii_skipped";

/** 计算 PII 配置稳定指纹（任一开关/模式/自定义项/白名单变化都会令旧跳过水位自动失效）。 */
export function computePiiPolicyHash(config: PiiConfig): string {
  const canonical = {
    enabled_for_cloud: config.enabled_for_cloud,
    mode: config.mode,
    builtin_categories: {
      api_key: config.builtin_categories.api_key,
      cn_id_card: config.builtin_categories.cn_id_card,
      cn_phone: config.builtin_categories.cn_phone,
      email: config.builtin_categories.email,
    },
    custom_items: [...config.custom_items]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((item) => ({
        id: item.id,
        match_type: item.match_type,
        pattern: item.pattern,
        placeholder: item.placeholder,
        enabled: item.enabled,
      })),
    allowlist: [...config.allowlist].sort(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

/** 编码「因 PII skip_document 跳过」的三态水位值。 */
export function encodePiiSkippedWatermark(contentHash: string, piiPolicyHash: string): string {
  return `${PII_SKIPPED_PREFIX}${piiPolicyHash}:${contentHash}`;
}

/** 判定单篇文档相对当前 `(contentHash, piiPolicyHash)` 的三态编译状态。 */
export function classifyDocCompileState(
  docId: string,
  contentHash: string,
  watermarks: Readonly<Record<string, string>>,
  piiPolicyHash: string,
): DocCompileState {
  const recorded = watermarks[docId];
  if (recorded === contentHash) {
    return "completed";
  }
  if (
    piiPolicyHash.length > 0 &&
    recorded === encodePiiSkippedWatermark(contentHash, piiPolicyHash)
  ) {
    return "pii_skipped";
  }
  return "pending";
}
