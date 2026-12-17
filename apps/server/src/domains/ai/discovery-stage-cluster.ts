import type {
  Concept,
  DiscoveryRunRequest,
  DiscoveryRunResponse,
  OntologyFile,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { recordSingleDocDiscoveryOutcome } from "./discovery-chunk-cache.js";
import { runCrossDocSynonymClustering } from "./discovery-clustering.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  buildDiscoveryResponse,
  finishDiscoveryRun,
} from "./discovery-run-types.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";

/** 纯函数：判定发现运行终态。 */
export function resolveDiscoveryFinalStatus(
  totals: Pick<RunTotals, "processed" | "piiSkipped" | "failedBatches">,
  succeededPlansCount: number,
): "completed" | "failed" | "skipped_pii" {
  if (totals.processed === 0 && totals.piiSkipped > 0) {
    return "skipped_pii";
  }
  if (totals.failedBatches > 0 && succeededPlansCount === 0) {
    return "failed";
  }
  return "completed";
}

/** 纯函数：单篇发现失败原因摘要。 */
export function summarizeDocDiscoveryStatusReason(
  totals: Pick<RunTotals, "truncatedBatches">,
): string {
  return totals.truncatedBatches > 0
    ? "结构化输出截断，缩量重试后仍未闭合"
    : "模型返回格式异常，未能提取有效概念";
}

/** 阶段 5：跨篇同义归并（ADR-058）+ 终态落库 + 响应组装。 */
export async function finalizeDiscoveryWithClusteringStage(input: {
  readonly store: ReadModelStore;
  readonly security: LocalSecurityManager | undefined;
  readonly piiGuard: PiiGuard;
  readonly auditor: DiscoveryRunAuditor;
  readonly clusteringLlm: DiscoveryLlmCaller;
  readonly runId: string;
  readonly request: DiscoveryRunRequest;
  readonly documents: readonly RuntimeDocument[];
  readonly plans: readonly DocumentProcessPlan[];
  readonly ontology: OntologyFile;
  readonly certified: Concept[];
  readonly totals: RunTotals;
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly skippedPlanHashes: Readonly<Record<string, string>>;
  readonly succeededPlanHashes: Readonly<Record<string, string>>;
  readonly truncatedPlanHashes: Readonly<Record<string, string>>;
  readonly succeededPlansCount: number;
}): Promise<DiscoveryRunResponse> {
  const clustering = resolveEffectiveModelConfig("clustering", input.security?.getAiModelsConfig());
  if (clustering.slot.enabled) {
    input.totals.clustersAdded += await runCrossDocSynonymClustering({
      slot: clustering.slot,
      apiKey: clustering.apiKey,
      ontology: input.ontology,
      certified: input.certified,
      runId: input.runId,
      documentCount: input.plans.length,
      callLlm: input.clusteringLlm,
      auditor: input.auditor,
      persistDeps: { store: input.store, piiGuard: input.piiGuard, runId: input.runId },
    });
  }

  const status = resolveDiscoveryFinalStatus(input.totals, input.succeededPlansCount);
  const processedIds = input.plans.map((plan) => plan.documentId);
  finishDiscoveryRun(input.store, input.runId, status, input.totals, processedIds, {
    ...input.processedHashes,
    ...input.skippedPlanHashes,
    ...input.succeededPlanHashes,
    ...input.truncatedPlanHashes,
  });
  if (input.request.scope === "document" && input.documents[0]) {
    recordSingleDocDiscoveryOutcome(input.store, {
      runId: input.runId,
      documentId: input.documents[0].document.id,
      relativePath: input.documents[0].document.relative_path,
      ok: status !== "failed",
      reason: summarizeDocDiscoveryStatusReason(input.totals),
    });
  }
  return buildDiscoveryResponse(input.runId, status, input.totals);
}
