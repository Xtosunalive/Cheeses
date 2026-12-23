import crypto from "node:crypto";
import type { AiModelSlot, PiiConfig } from "@cheeses/shared";

/**
 * 语义编译多态水位纯函数（ADR-083 三态 + v2.0 M18 第 4 态，ADR-093）：
 * 在 `ai_runs.doc_hashes`（`Record<docId, string>`）上区分四态：
 * - `completed`：值为 `contentHash`；
 * - `pii_skipped`：值为 `pii_skipped:<piiPolicyHash>:<contentHash>`；
 * - `truncated_hold`：值为 `truncated:<modelFingerprint>:<contentHash>`（M18 / ADR-093：
 *   输出持续截断被诚实作废的文档，不推进完成水位；同模型同内容防重复白烧 Token，
 *   换模型或内容变更后自动回流待扫描）；
 * - `pending`：其余（未扫过 / 原文变动 / PII 策略变动 / 模型指纹变动，自动回流待扫描）。
 *
 * 点完「立即扫描」后 `pending_delta_docs_count` 必然归 0；被 `skip_document` 跳过的
 * 文档独立记入 `pii_skipped_docs_count`，只有原文内容或隐私配置发生变化时才回流重扫。
 */

const PII_SKIPPED_PREFIX = "pii_skipped:";
const TRUNCATED_PREFIX = "truncated:";
const HISTORY_SUPPLEMENT_PREFIX = "history:";

export type DocCompileState = "pending" | "completed" | "pii_skipped" | "truncated_hold";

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

/**
 * 计算发现模型槽位稳定指纹（M18 / ADR-093 截断水位第 1 段）：接口地址 + 模型名任何
 * 变化都会令旧 `truncated` 水位自动失效（换模型 = 允许重试，绝不永久锁死文档）。
 */
export function computeDiscoveryModelFingerprint(
  slot: Pick<AiModelSlot, "base_url" | "model">,
): string {
  return crypto
    .createHash("sha256")
    .update(`${slot.base_url.trim().toLowerCase()}|${slot.model.trim()}`)
    .digest("hex")
    .slice(0, 16);
}

/** 编码「因 PII skip_document 跳过」的水位值。 */
export function encodePiiSkippedWatermark(contentHash: string, piiPolicyHash: string): string {
  return `${PII_SKIPPED_PREFIX}${piiPolicyHash}:${contentHash}`;
}

/**
 * 编码第 4 种水位态（M18 / ADR-093）：`truncated:<model_fingerprint>:<content_hash>`。
 * 语义 = 该文档在本模型下输出持续截断、整批诚实作废，完成水位不推进；同模型同内容
 * 直接跳过防重复白烧 Token，模型或内容变化后自动回流 `pending`。
 */
export function encodeTruncatedWatermark(modelFingerprint: string, contentHash: string): string {
  return `${TRUNCATED_PREFIX}${modelFingerprint}:${contentHash}`;
}

/**
 * 编码第 5 种水位态（v3.7 W5）：`history:<历史资格指纹>:<content_hash>`。语义 = 该文档
 * 在本次历史补料授权状态下已处理（含补料资格判定）；指纹覆盖许可代次、单次失效计数、
 * 库运行态代次与模型/隐私策略——授权状态变化后自动回流一次，资格不变时缓存照常复用，
 * 绝不因补料资格存在而每轮全库重跑。
 */
export function encodeHistorySupplementWatermark(
  historyFingerprint: string,
  contentHash: string,
): string {
  return `${HISTORY_SUPPLEMENT_PREFIX}${historyFingerprint}:${contentHash}`;
}

/** 判定单篇文档相对当前 `(contentHash, piiPolicyHash, modelFingerprint)` 的多态编译状态。 */
export function classifyDocCompileState(
  docId: string,
  contentHash: string,
  watermarks: Readonly<Record<string, string>>,
  piiPolicyHash: string,
  modelFingerprint: string,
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
  if (
    modelFingerprint.length > 0 &&
    recorded === encodeTruncatedWatermark(modelFingerprint, contentHash)
  ) {
    return "truncated_hold";
  }
  return "pending";
}

/**
 * 单篇文档是否进入本轮发现候选（直接管线与后台作业共用的同一判定，纯函数）：
 * 增量语义与既有四态一致；在此基础上，具备历史补料资格（`historyFingerprint != null`）
 * 的「已完成」文档仅在水位未携带本次历史资格指纹时回流一次——指纹一致即复用缓存，
 * 无补料资格的文档保持既有增量路径与旧缓存语义完全不变。
 */
export function isDiscoveryRunCandidate(input: {
  readonly documentId: string;
  readonly contentHash: string;
  readonly hasContent: boolean;
  readonly force: boolean;
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly piiPolicyHash: string;
  readonly modelFingerprint: string;
  /** 本轮历史资格指纹（null = 无补料资格/补料停用）。 */
  readonly historyFingerprint: string | null;
}): boolean {
  if (!input.hasContent) return false;
  if (input.force) return true;
  // 已按本次历史资格指纹处理过：照常复用缓存（授权状态不变绝不重跑）。
  const recordedBefore = input.processedHashes[input.documentId];
  if (
    input.historyFingerprint != null &&
    input.historyFingerprint.length > 0 &&
    recordedBefore === encodeHistorySupplementWatermark(input.historyFingerprint, input.contentHash)
  ) {
    return false;
  }
  const state = classifyDocCompileState(
    input.documentId,
    input.contentHash,
    input.processedHashes,
    input.piiPolicyHash,
    input.modelFingerprint,
  );
  if (state === "pending") return true;
  if (state !== "completed") return false;
  const fingerprint = input.historyFingerprint;
  if (fingerprint == null || fingerprint.length === 0) return false;
  return (
    input.processedHashes[input.documentId] !==
    encodeHistorySupplementWatermark(fingerprint, input.contentHash)
  );
}
