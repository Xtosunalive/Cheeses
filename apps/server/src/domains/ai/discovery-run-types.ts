import type { DiscoveryRunResponse } from "@cheeses/shared";

export {
  type ChunkCallUnit,
  type DiscoveryHistorySupplementProvider,
  type DiscoveryHistorySupplementRef,
  type DiscoveryHistorySupplementService,
  type DocumentProcessPlan,
  oncePerRunSupplementProvider,
  planDocumentChunks,
} from "./discovery-chunk-plan.js";
export { resolveAuthorizedScopeDocuments } from "./discovery-scope-resolve.js";

/**
 * M9 发现运行共享类型与汇总门面（ADR-052）。
 */
export interface RunTotals {
  processed: number;
  pendingAdded: number;
  clustersAdded: number;
  pendingRelationsAdded: number;
  piiRedacted: number;
  piiSkipped: number;
  filtered: number;
  failedBatches: number;
  /** M18 / ADR-093：正常未闭合经确定性补齐后重过硬门成功的批次数。 */
  repairedBatches: number;
  /** M18 / ADR-093：截断缩量重试仍截断被诚实作废的批次数（完成水位不推进）。 */
  truncatedBatches: number;
}

export function emptyRunTotals(): RunTotals {
  return {
    processed: 0,
    pendingAdded: 0,
    clustersAdded: 0,
    pendingRelationsAdded: 0,
    piiRedacted: 0,
    piiSkipped: 0,
    filtered: 0,
    failedBatches: 0,
    repairedBatches: 0,
    truncatedBatches: 0,
  };
}

/** `incomplete_batches` = 补齐批次 + 截断作废批次（ADR-093，0 也显式产出）。 */
function countIncompleteBatches(totals: RunTotals): number {
  return totals.repairedBatches + totals.truncatedBatches;
}

/** 运行收尾：写 ai_runs 终态（水位合并语义由编排侧决定传入的 doc_hashes）。 */
export function finishDiscoveryRun(
  store: {
    updateAiRunStatus(
      runId: string,
      patch: {
        readonly status: "completed" | "failed" | "skipped_pii";
        readonly scopeDocIds?: readonly string[];
        readonly docHashes?: Readonly<Record<string, string>>;
        readonly piiRedactedCount?: number;
        readonly piiSkippedCount?: number;
        readonly filteredHallucinationCount?: number;
        readonly errorMessage?: string | null;
        readonly finishedAt?: string | null;
      },
    ): void;
  },
  runId: string,
  status: "completed" | "failed" | "skipped_pii",
  totals: RunTotals,
  processedIds: readonly string[],
  processedHash: Record<string, string>,
  errorMessage?: string,
): void {
  store.updateAiRunStatus(runId, {
    status,
    scopeDocIds: processedIds,
    docHashes: processedHash,
    piiRedactedCount: totals.piiRedacted,
    piiSkippedCount: totals.piiSkipped,
    filteredHallucinationCount: totals.filtered,
    errorMessage: errorMessage ?? buildRunErrorMessage(totals),
    finishedAt: new Date().toISOString(),
  });
}

/** 运行错误摘要（M18：截断作废与补齐均审计可见、不静默）。 */
function buildRunErrorMessage(totals: RunTotals): string | null {
  const parts: string[] = [];
  if (totals.failedBatches > 0) {
    parts.push(`${totals.failedBatches} 个批次结构化校验失败已整批作废`);
  }
  if (totals.truncatedBatches > 0) {
    parts.push(
      `${totals.truncatedBatches} 个批次输出持续截断已诚实作废（相关文档完成水位未推进，已记 truncated 水位防重复白烧 Token）`,
    );
  }
  if (totals.repairedBatches > 0) {
    parts.push(`${totals.repairedBatches} 个批次正常未闭合经补齐后重过硬门`);
  }
  return parts.length > 0 ? parts.join("；") : null;
}

/** 运行响应组装（编排侧纯函数；M18 起恒显式产出 `incomplete_batches`）。 */
export function buildDiscoveryResponse(
  runId: string,
  status: "completed" | "failed" | "skipped_pii",
  totals: RunTotals,
): DiscoveryRunResponse {
  return {
    run_id: runId,
    status,
    processed_docs: totals.processed,
    pending_concepts_added: totals.pendingAdded,
    clusters_added: totals.clustersAdded,
    pending_relations_added: totals.pendingRelationsAdded,
    pii_redacted_count: totals.piiRedacted,
    pii_skipped_count: totals.piiSkipped,
    filtered_hallucination_count: totals.filtered,
    incomplete_batches: countIncompleteBatches(totals),
  };
}
