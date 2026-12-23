import {
  type Concept,
  DISCOVERY_CHUNK_CONCURRENCY,
  DISCOVERY_DOC_MAX_AUTO_RETRIES,
  type DiscoveryJob,
  type DiscoveryJobDocError,
  type StartDiscoveryJobRequest,
} from "@cheeses/shared";
import type { PolicyEgress } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { isRetryableEndpointError, summarizeDocFailureReason } from "./discovery-chunk-cache.js";
import { type DocumentPlanContext, executeDocumentPlan } from "./discovery-document-plan.js";
import type { DiscoveryHistorySupplementProvider } from "./discovery-run-types.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  oncePerRunSupplementProvider,
  planDocumentChunks,
} from "./discovery-run-types.js";
import {
  type DiscoveryHistorySupplementRef,
  resolveAuthorizedScopeDocuments,
} from "./discovery-run-types.js";
import { retrieveGroundingConcepts } from "./grounding-retriever.js";
import type { PiiGuard } from "./pii-guard.js";
import { chunkMarkdownByHeadings } from "./prompt-fence.js";
import {
  encodeHistorySupplementWatermark,
  encodePiiSkippedWatermark,
  encodeTruncatedWatermark,
} from "./watermark.js";

/** 异步作业终态落库入参（ai_runs 历史审计 + discovery_jobs 终态单点真值合并语义）。 */
export interface FinalizeJobArgs {
  readonly jobId: string;
  readonly runId: string;
  readonly scope: string;
  readonly documentIds: readonly string[];
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly succeededPlanHashes: Readonly<Record<string, string>>;
  readonly skippedPlanHashes: Readonly<Record<string, string>>;
  readonly truncatedPlanHashes: Readonly<Record<string, string>>;
  readonly totals: RunTotals;
  readonly docErrors: readonly DiscoveryJobDocError[];
  readonly allPurePiiSkipped: boolean;
  readonly committedDocs: number;
  readonly cachedChunks: number;
  readonly status: "completed" | "failed";
  readonly errorMessage?: string;
}

/** 终态落库：回写 `ai_runs` 历史审计（关联 job_id）并将 `discovery_jobs` 推进至终态。 */
export function finalizeDiscoveryJob(store: ReadModelStore, args: FinalizeJobArgs): void {
  const finishedAt = new Date().toISOString();
  const mergedHashes = {
    ...args.processedHashes,
    ...args.skippedPlanHashes,
    ...args.succeededPlanHashes,
    ...args.truncatedPlanHashes,
  };
  const aiRunStatus =
    args.allPurePiiSkipped && args.docErrors.length === 0 ? ("skipped_pii" as const) : args.status;
  store.insertAiRun({
    run_id: args.runId,
    idempotency_key: `${args.scope}:${args.jobId}`,
    task_type: "discovery",
    status: aiRunStatus,
    scope_doc_ids: [...args.documentIds],
    doc_hashes: mergedHashes,
    pii_redacted_count: args.totals.piiRedacted,
    pii_skipped_count: args.totals.piiSkipped,
    filtered_hallucination_count: args.totals.filtered,
    error_message: args.errorMessage ?? null,
    job_id: args.jobId,
    started_at: store.discoveryJobs?.getJob(args.jobId)?.started_at ?? finishedAt,
    finished_at: finishedAt,
  });
  store.discoveryJobs?.updateJob(args.jobId, {
    run_id: args.runId,
    status: args.status,
    phase: "committing",
    committed_docs: args.committedDocs,
    failed_docs: args.docErrors.length,
    cached_chunks: args.cachedChunks,
    pending_concepts_added: args.totals.pendingAdded,
    clusters_added: args.totals.clustersAdded,
    pending_relations_added: args.totals.pendingRelationsAdded,
    pii_redacted_count: args.totals.piiRedacted,
    pii_skipped_count: args.totals.piiSkipped,
    filtered_hallucination_count: args.totals.filtered,
    incomplete_batches: args.totals.repairedBatches + args.totals.truncatedBatches,
    doc_errors: args.docErrors,
    error_message: args.errorMessage ?? null,
    finished_at: finishedAt,
  });
}

/**
 * M22 异步批量发现文档级并发执行器（从 `discovery-job-runner.ts` 拆出，保持单文件 ≤ 400 行）：
 * - 块级并发上限锁死为 `DISCOVERY_CHUNK_CONCURRENCY`（2）；
 * - 单篇瞬时端点故障自动退避重试上限 `DISCOVERY_DOC_MAX_AUTO_RETRIES`（2 次，共最多 3 次尝试）；
 * - 仅在文档成功提交后触发 `onDocumentCommitted`，确保 `committed_docs` 严格反映已提交进度。
 */

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function createInitialDiscoveryJob(
  jobId: string,
  input: StartDiscoveryJobRequest,
  totalDocs: number,
  now: string,
): DiscoveryJob {
  return {
    job_id: jobId,
    run_id: null,
    scope: input.scope,
    document_id: input.scope === "document" ? (input.document_id ?? null) : null,
    status: "running",
    phase: "scanning",
    total_docs: totalDocs,
    committed_docs: 0,
    failed_docs: 0,
    cached_chunks: 0,
    total_chunks: 0,
    pending_concepts_added: 0,
    clusters_added: 0,
    pending_relations_added: 0,
    pii_redacted_count: 0,
    pii_skipped_count: 0,
    filtered_hallucination_count: 0,
    incomplete_batches: 0,
    doc_errors: [],
    error_message: null,
    started_at: now,
    updated_at: now,
    finished_at: null,
  };
}

export async function buildCandidateDocumentPlans(args: {
  readonly store: ReadModelStore;
  readonly candidates: readonly RuntimeDocument[];
  readonly certified: readonly Concept[];
  readonly baseUrl: string;
  readonly egress: PolicyEgress;
  readonly piiGuard: PiiGuard;
  readonly piiSkipForCloud: boolean;
  readonly piiPolicyHash: string;
  readonly auditor: DiscoveryRunAuditor;
  readonly totals: RunTotals;
  readonly skippedPlanHashes: Record<string, string>;
  /** v3.7 W5：历史补料提供器（与直接管线共用；缺省零补料）。 */
  readonly historySupplement?: DiscoveryHistorySupplementProvider;
  /** v3.7 W5：本轮历史资格指纹（按文档判定；完成水位携带，授权状态变化回流一次）。 */
  readonly historyWatermarkFor?: (documentId: string) => string | null;
}): Promise<{ readonly plans: DocumentProcessPlan[]; readonly skippedOrEmptyDocs: number }> {
  const plans: DocumentProcessPlan[] = [];
  let skippedOrEmptyDocs = 0;
  // 整轮只允许一个短编号映射（跨文档跨块）：计划期顺序解析，首个命中即整轮唯一。
  const resolveHistorySupplement = args.historySupplement
    ? oncePerRunSupplementProvider(args.historySupplement)
    : null;
  for (const runtime of args.candidates) {
    // 补料提供器按块预解析（计划期顺序执行），再以同步查表进入切块计划。
    const historyByStartLine = new Map<number, DiscoveryHistorySupplementRef>();
    if (resolveHistorySupplement) {
      for (const chunk of chunkMarkdownByHeadings(runtime.content_markdown ?? "")) {
        const resolved = await resolveHistorySupplement({
          documentId: runtime.document.id,
          chunkText: chunk.text,
          chunkStartLine: chunk.start_line,
        });
        if (resolved) historyByStartLine.set(chunk.start_line, resolved);
      }
    }
    const plan = planDocumentChunks(runtime, args.baseUrl, args.piiGuard, {
      resolveForChunk: (chunkText) =>
        retrieveGroundingConcepts({
          store: args.store,
          certified: args.certified,
          docRuntime: runtime,
          chunkText,
          egress: args.egress,
          piiSkipForCloud: args.piiSkipForCloud,
        }).referenceBlock,
      resolveHistory: ({ chunkStartLine }) => historyByStartLine.get(chunkStartLine) ?? null,
    });
    if (plan.skipped) {
      args.totals.piiSkipped += 1;
      if (args.piiPolicyHash.length > 0) {
        args.skippedPlanHashes[runtime.document.id] = encodePiiSkippedWatermark(
          runtime.document.content_hash,
          args.piiPolicyHash,
        );
      }
      args.auditor.appendPiiAudit(
        "skipped",
        runtime.document.id,
        `含敏感项按策略自动跳过（${plan.piiHitSummary}）`,
      );
      skippedOrEmptyDocs += 1;
      continue;
    }
    if (plan.plan) {
      const historyFingerprint = args.historyWatermarkFor?.(runtime.document.id) ?? null;
      const planWithWatermark: DocumentProcessPlan = historyFingerprint
        ? {
            ...plan.plan,
            historyWatermarkHash: encodeHistorySupplementWatermark(
              historyFingerprint,
              plan.plan.contentHash,
            ),
          }
        : plan.plan;
      plans.push(planWithWatermark);
      args.totals.piiRedacted += plan.plan.piiRedactedCount;
      if (plan.plan.piiRedactedCount > 0) {
        args.auditor.appendPiiAudit(
          "ok",
          runtime.document.id,
          `自动脱敏 ${plan.plan.piiRedactedCount} 处后发送（回包当次还原）`,
        );
      }
    } else {
      skippedOrEmptyDocs += 1;
    }
  }
  return { plans, skippedOrEmptyDocs };
}

export async function runDiscoveryPlansConcurrent(args: {
  readonly plans: readonly DocumentProcessPlan[];
  readonly processCtx: DocumentPlanContext;
  readonly modelFingerprint: string;
  readonly relPathByDocId: ReadonlyMap<string, string>;
  readonly retryDelayMs: number;
  readonly totals: RunTotals;
  readonly docErrors: DiscoveryJobDocError[];
  readonly succeededPlanHashes: Record<string, string>;
  readonly truncatedPlanHashes: Record<string, string>;
  readonly onDocumentCommitted: (cachedChunks: number) => void;
  readonly onDocumentFailed: (cachedChunks: number) => void;
}): Promise<void> {
  const planQueue = [...args.plans];
  const workerCount = Math.min(DISCOVERY_CHUNK_CONCURRENCY, planQueue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (let plan = planQueue.shift(); plan; plan = planQueue.shift()) {
        await runSinglePlanWithRetry({
          plan,
          processCtx: args.processCtx,
          modelFingerprint: args.modelFingerprint,
          relativePath: args.relPathByDocId.get(plan.documentId) ?? plan.documentId,
          retryDelayMs: args.retryDelayMs,
          totals: args.totals,
          docErrors: args.docErrors,
          succeededPlanHashes: args.succeededPlanHashes,
          truncatedPlanHashes: args.truncatedPlanHashes,
          onDocumentCommitted: args.onDocumentCommitted,
          onDocumentFailed: args.onDocumentFailed,
        });
      }
    }),
  );
}

async function runSinglePlanWithRetry(args: {
  readonly plan: DocumentProcessPlan;
  readonly processCtx: DocumentPlanContext;
  readonly modelFingerprint: string;
  readonly relativePath: string;
  readonly retryDelayMs: number;
  readonly totals: RunTotals;
  readonly docErrors: DiscoveryJobDocError[];
  readonly succeededPlanHashes: Record<string, string>;
  readonly truncatedPlanHashes: Record<string, string>;
  readonly onDocumentCommitted: (cachedChunks: number) => void;
  readonly onDocumentFailed: (cachedChunks: number) => void;
}): Promise<void> {
  const maxAttempts = 1 + DISCOVERY_DOC_MAX_AUTO_RETRIES;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await executeDocumentPlan(args.plan, args.processCtx);
      args.totals.processed += 1;
      args.totals.pendingAdded += res.pendingAdded;
      args.totals.clustersAdded += res.clustersAdded;
      args.totals.pendingRelationsAdded += res.pendingRelationsAdded;
      args.totals.filtered += res.filtered;
      args.totals.failedBatches += res.failedBatches;
      args.totals.repairedBatches += res.repairedBatches;
      args.totals.truncatedBatches += res.truncatedBatches;
      if (res.failedBatches === 0) {
        // 完成水位携带本次历史资格指纹（无补料任务与既有 plain contentHash 语义一致）。
        args.succeededPlanHashes[args.plan.documentId] =
          args.plan.historyWatermarkHash ?? args.plan.contentHash;
        args.onDocumentCommitted(res.cachedChunks);
        return;
      }
      if (res.truncatedBatches > 0) {
        args.truncatedPlanHashes[args.plan.documentId] = encodeTruncatedWatermark(
          args.modelFingerprint,
          args.plan.contentHash,
        );
        args.docErrors.push({
          document_id: args.plan.documentId,
          relative_path: args.relativePath,
          reason: "结构化输出截断，缩量重试后仍未闭合",
          failed_at: new Date().toISOString(),
          attempts: attempt,
        });
        args.onDocumentFailed(res.cachedChunks);
        return;
      }
      args.docErrors.push({
        document_id: args.plan.documentId,
        relative_path: args.relativePath,
        reason: "模型返回格式异常，未能提取有效概念",
        failed_at: new Date().toISOString(),
        attempts: attempt,
      });
      args.onDocumentFailed(res.cachedChunks);
      return;
    } catch (err) {
      if (attempt < maxAttempts && isRetryableEndpointError(err)) {
        await sleep(args.retryDelayMs * attempt);
        continue;
      }
      args.totals.failedBatches += 1;
      args.docErrors.push({
        document_id: args.plan.documentId,
        relative_path: args.relativePath,
        reason: summarizeDocFailureReason(err),
        failed_at: new Date().toISOString(),
        attempts: attempt,
      });
      args.onDocumentFailed(0);
      return;
    }
  }
}
