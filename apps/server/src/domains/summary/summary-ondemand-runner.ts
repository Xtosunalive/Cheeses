import type { AiModelSlot, ContextLayerCitation, ContextLayerSummary } from "@cheeses/shared";
import {
  type PiiGuard,
  aiProviderDisplay,
  callChatCompletion,
  resolveAiTimeoutMs,
} from "../ai/index.js";
import type { VerifiedPassageSource } from "./summary-ground-truth.js";
import {
  type OnDemandAuditContext,
  type OnDemandAuditStore,
  recordOnDemandFailure,
  recordOnDemandSuccess,
} from "./summary-ondemand-audit.js";
import { classifyOnDemandError, fenceUntrustedPassage } from "./summary-ondemand-pure.js";
import {
  buildEmptyContextLayerSummary,
  buildSummaryPromptMessages,
  parseAndValidateSummaryOutput,
} from "./summary-pure.js";

export interface OnDemandRunnerParams {
  readonly flightKey: string;
  readonly passageId: string;
  readonly citation: ContextLayerCitation;
  readonly source: VerifiedPassageSource;
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly promptVer: string;
  readonly piiPolicyHash: string;
  readonly piiGuard: PiiGuard;
  readonly chatCompletion?: typeof callChatCompletion;
  readonly store: OnDemandAuditStore;
}

/**
 * 执行单次按需摘要生成：PiiGuard 出域守卫 → Prompt Fencing → Chat Completion →
 * JSON 校验 → 落盘 vectors.sqlite / ai_runs / ai_audit_logs。
 */
export async function runOnDemandGeneration(
  params: OnDemandRunnerParams,
): Promise<ContextLayerSummary> {
  const startedMs = Date.now();
  const ctx: OnDemandAuditContext = {
    flightKey: params.flightKey,
    passageId: params.passageId,
    citation: params.citation,
    source: params.source,
    slot: params.slot,
    promptVer: params.promptVer,
    piiPolicyHash: params.piiPolicyHash,
    startedAt: new Date(startedMs).toISOString(),
    startedMs,
  };
  const provider = aiProviderDisplay(params.slot.base_url);

  let piiDecision: ReturnType<PiiGuard["guard"]>;
  try {
    piiDecision = params.piiGuard.guard(params.source.excerpt, params.slot.base_url);
  } catch {
    return recordOnDemandFailure(params.store, ctx, {
      provider,
      errorCode: "pii_guard_failed",
      retryable: false,
      runStatus: "failed",
      auditCategory: "pii_event",
      auditStatus: "error",
      detailSummary: "按需摘要出域隐私守卫失败（已阻断外发）",
      piiRedactedCount: 0,
      piiSkippedCount: 0,
    });
  }

  if (piiDecision.action === "skip") {
    return recordOnDemandFailure(params.store, ctx, {
      provider,
      errorCode: "pii_blocked",
      retryable: false,
      runStatus: "skipped_pii",
      auditCategory: "pii_event",
      auditStatus: "skipped",
      detailSummary: piiDecision.hit_summary
        ? `PII 拦截跳过外发：${piiDecision.hit_summary}`
        : "PII 拦截跳过外发",
      piiRedactedCount: 0,
      piiSkippedCount: 1,
    });
  }

  const piiRedactedCount = piiDecision.action === "redact" ? piiDecision.hit_count : 0;
  const messages = buildSummaryPromptMessages({
    startLine: params.citation.start_line,
    endLine: params.citation.end_line,
    fencedRedactedContent: fenceUntrustedPassage(piiDecision.text),
  });

  try {
    const chatFn = params.chatCompletion ?? callChatCompletion;
    const llm = await chatFn({
      slot: params.slot,
      apiKey: params.apiKey,
      messages,
      timeoutMs: resolveAiTimeoutMs(),
      responseFormat: { type: "json_object" },
      quietErrors: true,
    });
    if (!params.store.isWritable()) {
      return buildEmptyContextLayerSummary(params.passageId, "no_match", "l1");
    }

    const parsed = parseAndValidateSummaryOutput(llm.content);
    if (!parsed.ok) {
      return recordOnDemandFailure(params.store, ctx, {
        provider: llm.provider,
        errorCode: "invalid_summary_output",
        retryable: true,
        runStatus: "failed",
        auditCategory: "llm_call",
        auditStatus: "error",
        detailSummary: `按需摘要输出格式非法：${parsed.reason}`,
        piiRedactedCount,
        piiSkippedCount: 0,
        responseModel: llm.response_model,
        inputTokens: llm.input_tokens,
        outputTokens: llm.output_tokens,
        finishReason: llm.finish_reason,
        durationMs: llm.latency_ms,
      });
    }

    return recordOnDemandSuccess(params.store, ctx, {
      l0: parsed.l0,
      l1Facts: parsed.l1Facts,
      piiRedactedCount,
      provider: llm.provider,
      requestModel: llm.request_model,
      responseModel: llm.response_model,
      inputTokens: llm.input_tokens,
      outputTokens: llm.output_tokens,
      finishReason: llm.finish_reason,
      latencyMs: llm.latency_ms,
    });
  } catch (err) {
    if (!params.store.isWritable()) {
      return buildEmptyContextLayerSummary(params.passageId, "no_match", "l1");
    }
    const { errorCode, retryable } = classifyOnDemandError(err);
    return recordOnDemandFailure(params.store, ctx, {
      provider,
      errorCode,
      retryable,
      runStatus: "failed",
      auditCategory: "llm_call",
      auditStatus: "error",
      detailSummary: `按需摘要生成失败：${errorCode}`,
      piiRedactedCount,
      piiSkippedCount: 0,
    });
  }
}
