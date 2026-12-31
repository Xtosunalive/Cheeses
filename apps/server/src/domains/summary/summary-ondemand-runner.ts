import type { AiModelSlot, ContextLayerCitation, ContextLayerSummary } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import {
  type PiiGuard,
  aiProviderDisplay,
  callChatCompletion,
  resolveAiTimeoutMs,
  resolveEffectiveModelConfig,
} from "../ai/index.js";
import type { VerifiedPassageSource } from "./summary-ground-truth.js";
import {
  type OnDemandAuditContext,
  type OnDemandAuditStore,
  recordOnDemandFailure,
  recordOnDemandSuccess,
} from "./summary-ondemand-audit.js";
import {
  classifyOnDemandError,
  fenceUntrustedPassage,
  isChatSlotReadyForOnDemand,
  summaryPolicyHash,
} from "./summary-ondemand-pure.js";
import {
  buildEmptyContextLayerSummary,
  buildSummaryPromptMessages,
  parseAndValidateSummaryOutput,
  verifyLineRangeGroundTruth,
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
  readonly libraryRealDir: string;
  readonly chatCompletion?: typeof callChatCompletion;
  readonly store: OnDemandAuditStore;
}

/**
 * 写缓存前全量实时重验当前原段、文档边界、磁盘真身、chat 模型槽位与 PII 策略是否仍与生成起点一致。
 * 任一条件失配均阻断回写（绝不覆盖新策略缓存或将已排除/改写文档的旧结果写入）。
 */
function isGenerationSnapshotValid(params: OnDemandRunnerParams): boolean {
  try {
    if (!params.store.isWritable()) return false;

    const passage = params.store.store.passages?.getById(params.passageId);
    if (!passage) return false;
    if (
      passage.document_id !== params.citation.document_id ||
      passage.start_line !== params.citation.start_line ||
      passage.end_line !== params.citation.end_line ||
      passage.passage_hash !== params.citation.passage_hash
    ) {
      return false;
    }

    const runtimeDoc = params.store.store.getDocumentById(passage.document_id);
    if (!runtimeDoc) return false;
    const doc = runtimeDoc.document;
    const currentIgnorePaths = params.store.store.getOntology().ignore_paths;
    if (
      doc.mount_status !== "mounted" ||
      doc.excluded_by_blacklist ||
      isBlacklistedRelPath(doc.relative_path, currentIgnorePaths) ||
      doc.relative_path !== params.citation.relative_path
    ) {
      return false;
    }

    const expectedHash = doc.content_hash ?? doc.acknowledged_hash;
    if (expectedHash !== params.source.contentHash) return false;

    const current = loadCurrentSource(params.libraryRealDir, doc.relative_path);
    if (current.hash !== params.source.contentHash) return false;
    const truth = verifyLineRangeGroundTruth(current.raw, passage.start_line, passage.end_line);
    if (!truth.ok || truth.lineHash !== params.source.lineHash) return false;
    current.assertUnchanged();

    const { slot: currentSlot } = resolveEffectiveModelConfig(
      "chat",
      params.store.localSecurity.getAiModelsConfig(),
    );
    if (!isChatSlotReadyForOnDemand(currentSlot) || currentSlot.model !== params.slot.model) {
      return false;
    }

    const currentPiiPolicyHash = summaryPolicyHash(
      params.store.localSecurity.getPiiConfig(),
      currentSlot.base_url,
    );
    return currentPiiPolicyHash === params.piiPolicyHash;
  } catch {
    return false;
  }
}

/**
 * 执行单次按需摘要生成：PiiGuard 出域守卫 → Prompt Fencing → Chat Completion →
 * JSON 校验 → 写前全量重验 → 落盘 vectors.sqlite / ai_runs / ai_audit_logs。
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
  const commitFailure = (
    failure: Parameters<typeof recordOnDemandFailure>[2],
  ): ContextLayerSummary => {
    if (!isGenerationSnapshotValid(params)) {
      return buildEmptyContextLayerSummary(params.passageId, "no_match", "l1");
    }
    return recordOnDemandFailure(params.store, ctx, failure);
  };

  let piiDecision: ReturnType<PiiGuard["guard"]>;
  try {
    piiDecision = params.piiGuard.guard(params.source.excerpt, params.slot.base_url);
  } catch {
    return commitFailure({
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
    return commitFailure({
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

  let llm: Awaited<ReturnType<typeof callChatCompletion>>;
  try {
    const chatFn = params.chatCompletion ?? callChatCompletion;
    llm = await chatFn({
      slot: params.slot,
      apiKey: params.apiKey,
      messages,
      timeoutMs: resolveAiTimeoutMs(),
      responseFormat: { type: "json_object" },
      quietErrors: true,
    });
  } catch (err) {
    const { errorCode, retryable } = classifyOnDemandError(err);
    return commitFailure({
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
  if (!isGenerationSnapshotValid(params)) {
    return buildEmptyContextLayerSummary(params.passageId, "no_match", "l1");
  }

  const parsed = parseAndValidateSummaryOutput(llm.content);
  if (!parsed.ok) {
    return commitFailure({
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
}
