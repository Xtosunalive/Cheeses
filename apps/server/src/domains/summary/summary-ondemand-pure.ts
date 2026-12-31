import { createHash } from "node:crypto";
import { type AiModelSlot, CheesesError, type PiiConfig } from "@cheeses/shared";
import { computePiiPolicyHash, isLoopbackBaseUrl } from "../ai/index.js";

/** 同名模型切换端点也会改变脱敏边界。只将指纹写入缓存和审计，保留路径大小写。 */
export function summaryPolicyHash(config: PiiConfig, baseUrl: string): string {
  const identity = [computePiiPolicyHash(config), baseUrl.trim()];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

const FENCE_OPEN_TAG = "<untrusted_document_block>";
const FENCE_CLOSE_TAG = "</untrusted_document_block>";

/**
 * 对不可信文档摘录做 prompt fencing，转义内部同名围栏标签并去除空字节，
 * 配合 `buildSummaryPromptMessages` 防御 prompt injection（零 I/O）。
 */
export function fenceUntrustedPassage(rawExcerpt: string): string {
  const sanitized = rawExcerpt
    .replace(/\0/g, "")
    .replace(/<\s*(\/?)\s*untrusted_document_block/gi, "&lt;$1untrusted_document_block");
  return `${FENCE_OPEN_TAG}\n${sanitized}\n${FENCE_CLOSE_TAG}`;
}

/**
 * 生成按需摘要同段单飞去重键（以 JSON 数组序列化防冒号/分隔符碰撞）。
 */
export function buildSummaryInFlightKey(parts: {
  readonly libraryId: string;
  readonly passageId: string;
  readonly contentHash: string;
  readonly modelId: string;
  readonly promptVer: string;
  readonly piiPolicyHash: string;
}): string {
  return JSON.stringify([
    parts.libraryId,
    parts.passageId,
    parts.contentHash,
    parts.modelId,
    parts.promptVer,
    parts.piiPolicyHash,
  ]);
}

/**
 * 判定对话模型槽位是否可用于按需即时摘要：需启用且配置非空模型/地址，
 * 非回环地址必须已配置密钥（本机 Ollama 等回环地址允许无密钥）。
 */
export function isChatSlotReadyForOnDemand(slot: AiModelSlot): boolean {
  if (!slot.enabled) return false;
  if (slot.base_url.trim().length === 0 || slot.model.trim().length === 0) return false;
  return isLoopbackBaseUrl(slot.base_url) || slot.api_key_configured;
}

const RETRYABLE_CHEESES_CODES = new Set([
  "AI_ENDPOINT_ERROR",
  "AI_ENDPOINT_UNREACHABLE",
  "AI_ENDPOINT_TIMEOUT",
  "AI_OUTPUT_TRUNCATED",
  "RATE_LIMITED",
]);

const NON_RETRYABLE_CHEESES_CODES = new Set([
  "pii_blocked",
  "pii_guard_failed",
  "PATH_FORBIDDEN",
  "AI_SCOPE_FORBIDDEN",
  "AI_CONSENT_REQUIRED",
  "UNAUTHORIZED",
  "ROLE_FORBIDDEN",
]);

export function canRetrySummaryFailure(code: string): boolean {
  return !NON_RETRYABLE_CHEESES_CODES.has(code);
}

/**
 * 将按需生成过程中的异常映射为稳定英文错误码与可重试标记（供前端中文映射函数消费）。
 */
export function classifyOnDemandError(err: unknown): {
  readonly errorCode: string;
  readonly retryable: boolean;
} {
  if (err instanceof CheesesError) {
    if (RETRYABLE_CHEESES_CODES.has(err.code)) {
      return { errorCode: err.code, retryable: true };
    }
    if (!canRetrySummaryFailure(err.code)) {
      return { errorCode: err.code, retryable: false };
    }
    return { errorCode: err.code, retryable: err.status >= 500 };
  }

  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return { errorCode: "AI_ENDPOINT_TIMEOUT", retryable: true };
    }
    if (
      err.message === "invalid_summary_output" ||
      err.message.startsWith("invalid_summary_output:")
    ) {
      return { errorCode: "invalid_summary_output", retryable: true };
    }
    if (err.message === "pii_guard_failed" || err.message === "pii_blocked") {
      return { errorCode: err.message, retryable: false };
    }
  }

  return { errorCode: "summary_generation_failed", retryable: true };
}
