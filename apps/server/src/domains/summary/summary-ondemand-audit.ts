import crypto from "node:crypto";
import type {
  AiAuditStatus,
  AiModelSlot,
  AiRunStatus,
  ContextLayerCitation,
  ContextLayerSummary,
  NewAiAuditLog,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageSummaryUpsert, VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import type { VerifiedPassageSource } from "./summary-ground-truth.js";
import { buildContextLayerSummaryPayload } from "./summary-pure.js";

export interface OnDemandAuditContext {
  readonly flightKey: string;
  readonly passageId: string;
  readonly citation: ContextLayerCitation;
  readonly source: VerifiedPassageSource;
  readonly slot: AiModelSlot;
  readonly promptVer: string;
  readonly piiPolicyHash: string;
  readonly startedAt: string;
  readonly startedMs: number;
}

export interface OnDemandAuditStore {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly isWritable: () => boolean;
}

function persistRunAndAudit(
  deps: OnDemandAuditStore,
  ctx: OnDemandAuditContext,
  params: {
    readonly finishedAt: string;
    readonly runStatus: AiRunStatus;
    readonly errorMessage: string | null;
    readonly piiRedactedCount: number;
    readonly piiSkippedCount: number;
    readonly auditEntry: NewAiAuditLog;
  },
): string | null {
  const runId = crypto.randomUUID();
  let retentionDays: number | undefined;
  try {
    retentionDays = deps.localSecurity.getAuditRetentionDays();
  } catch {
    retentionDays = undefined;
  }
  try {
    deps.store.insertAiRun(
      {
        run_id: runId,
        idempotency_key: `summary_ondemand:${ctx.flightKey}:${ctx.startedAt}`,
        task_type: "chat",
        status: params.runStatus,
        scope_doc_ids: [ctx.citation.document_id],
        doc_hashes: { [ctx.citation.document_id]: ctx.source.contentHash },
        pii_redacted_count: params.piiRedactedCount,
        pii_skipped_count: params.piiSkippedCount,
        filtered_hallucination_count: 0,
        error_message: params.errorMessage,
        job_id: null,
        started_at: ctx.startedAt,
        finished_at: params.finishedAt,
      },
      params.auditEntry,
      retentionDays,
    );
    return runId;
  } catch {
    return null;
  }
}

function saveSummary(
  deps: OnDemandAuditStore,
  ctx: OnDemandAuditContext,
  entry: Pick<PassageSummaryUpsert, "status" | "l0Text" | "l1Facts" | "errorMessage" | "updatedAt">,
): boolean {
  try {
    return (
      deps.summaryOps?.upsertSummary({
        passageId: ctx.passageId,
        documentId: ctx.citation.document_id,
        contentHash: ctx.source.contentHash,
        passageHash: ctx.citation.passage_hash,
        startLine: ctx.citation.start_line,
        endLine: ctx.citation.end_line,
        modelId: ctx.slot.model,
        promptVer: ctx.promptVer,
        piiPolicyHash: ctx.piiPolicyHash,
        ...entry,
      }) ?? false
    );
  } catch {
    return false;
  }
}

function storageFailure(ctx: OnDemandAuditContext, errorMessage: string): ContextLayerSummary {
  return buildContextLayerSummaryPayload({
    passageId: ctx.passageId,
    citation: ctx.citation,
    contentHash: ctx.source.contentHash,
    excerpt: ctx.source.excerpt,
    status: "failed",
    l0: null,
    l1Facts: [],
    modelId: ctx.slot.model,
    promptVer: ctx.promptVer,
    updatedAt: null,
    errorMessage,
    retryable: true,
    detailLevel: "l1",
  });
}

export function recordOnDemandSuccess(
  deps: OnDemandAuditStore,
  ctx: OnDemandAuditContext,
  params: {
    readonly l0: string;
    readonly l1Facts: readonly string[];
    readonly piiRedactedCount: number;
    readonly provider: string;
    readonly requestModel: string;
    readonly responseModel: string;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly finishReason: string;
    readonly latencyMs: number;
  },
): ContextLayerSummary {
  const now = new Date().toISOString();
  const runId = persistRunAndAudit(deps, ctx, {
    finishedAt: now,
    runStatus: "completed",
    errorMessage: null,
    piiRedactedCount: params.piiRedactedCount,
    piiSkippedCount: 0,
    auditEntry: {
      category: "llm_call",
      operation: "summary_ondemand",
      actor: "LocalOwner",
      provider: params.provider,
      request_model: params.requestModel,
      response_model: params.responseModel,
      input_tokens: params.inputTokens,
      output_tokens: params.outputTokens,
      finish_reason: params.finishReason,
      status: "ok",
      ref_ids: [ctx.citation.document_id, ctx.passageId],
      detail_summary:
        params.piiRedactedCount > 0
          ? `按需摘要生成成功（已脱敏 ${params.piiRedactedCount} 处）`
          : "按需摘要生成成功",
      duration_ms: params.latencyMs,
    },
  });
  if (!runId) return storageFailure(ctx, "summary_audit_failed");
  const saved = saveSummary(deps, ctx, {
    l0Text: params.l0,
    l1Facts: params.l1Facts,
    status: "ready",
    errorMessage: null,
    updatedAt: now,
  });
  if (!saved) {
    // 模型调用确实成功，保留调用审计；本次摘要运行因缓存写入失败而终止。
    deps.store.updateAiRunStatus(runId, { status: "failed", errorMessage: "summary_cache_failed" });
    return storageFailure(ctx, "summary_cache_failed");
  }
  return buildContextLayerSummaryPayload({
    passageId: ctx.passageId,
    citation: ctx.citation,
    contentHash: ctx.source.contentHash,
    excerpt: ctx.source.excerpt,
    status: "ready",
    l0: params.l0,
    l1Facts: params.l1Facts,
    modelId: ctx.slot.model,
    promptVer: ctx.promptVer,
    updatedAt: now,
    errorMessage: null,
    retryable: false,
    detailLevel: "l1",
  });
}

export function recordOnDemandFailure(
  deps: OnDemandAuditStore,
  ctx: OnDemandAuditContext,
  params: {
    readonly provider: string;
    readonly errorCode: string;
    readonly retryable: boolean;
    readonly runStatus: AiRunStatus;
    readonly auditCategory: "llm_call" | "pii_event";
    readonly auditStatus: AiAuditStatus;
    readonly detailSummary: string;
    readonly piiRedactedCount: number;
    readonly piiSkippedCount: number;
    readonly responseModel?: string;
    readonly inputTokens?: number | null;
    readonly outputTokens?: number | null;
    readonly finishReason?: string;
    readonly durationMs?: number;
  },
): ContextLayerSummary {
  const now = new Date().toISOString();
  if (deps.isWritable()) {
    const runId = persistRunAndAudit(deps, ctx, {
      finishedAt: now,
      runStatus: params.runStatus,
      errorMessage: params.errorCode,
      piiRedactedCount: params.piiRedactedCount,
      piiSkippedCount: params.piiSkippedCount,
      auditEntry: {
        category: params.auditCategory,
        operation: "summary_ondemand",
        actor: "LocalOwner",
        provider: params.provider,
        request_model: ctx.slot.model,
        response_model: params.responseModel ?? "",
        input_tokens: params.inputTokens ?? null,
        output_tokens: params.outputTokens ?? null,
        finish_reason: params.finishReason ?? "",
        status: params.auditStatus,
        ref_ids: [ctx.citation.document_id, ctx.passageId],
        detail_summary: params.detailSummary,
        duration_ms: params.durationMs ?? Math.max(0, Date.now() - ctx.startedMs),
      },
    });
    if (!runId && params.retryable) return storageFailure(ctx, "summary_audit_failed");
    // 失败缓存仅用于展示。即使缓存拒写，仍需保留原始错误和隐私拦截的不可重试语义。
    if (runId) {
      saveSummary(deps, ctx, {
        l0Text: "",
        l1Facts: [],
        status: "failed",
        errorMessage: params.errorCode,
        updatedAt: now,
      });
    }
  }
  return buildContextLayerSummaryPayload({
    passageId: ctx.passageId,
    citation: ctx.citation,
    contentHash: ctx.source.contentHash,
    excerpt: ctx.source.excerpt,
    status: "failed",
    l0: null,
    l1Facts: [],
    modelId: ctx.slot.model,
    promptVer: ctx.promptVer,
    updatedAt: now,
    errorMessage: params.errorCode,
    retryable: params.retryable,
    detailLevel: "l1",
  });
}
