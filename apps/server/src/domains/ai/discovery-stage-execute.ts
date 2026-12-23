import type { Concept, DecisionEntry, DiscoveryRunRequest, OntologyFile } from "@cheeses/shared";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import {
  computeDiscoveryPromptVer,
  recordSingleDocDiscoveryOutcome,
  summarizeDocFailureReason,
} from "./discovery-chunk-cache.js";
import { type DocumentPlanContext, executeDocumentPlan } from "./discovery-document-plan.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  finishDiscoveryRun,
} from "./discovery-run-types.js";
import type { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";
import { encodeTruncatedWatermark } from "./watermark.js";

const DISCOVERY_CONCURRENCY = 2;

/** 阶段 4：并发 2 执行块级调用 + 块缓存复用 + VAL-08 校验门 + 派生层落库。 */
export async function executeDiscoveryPlansStage(input: {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly auditor: DiscoveryRunAuditor;
  readonly callLlm: DiscoveryLlmCaller;
  readonly runId: string;
  readonly request: DiscoveryRunRequest;
  readonly documents: readonly RuntimeDocument[];
  readonly plans: readonly DocumentProcessPlan[];
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly totals: RunTotals;
  readonly slot: ReturnType<typeof resolveEffectiveModelConfig>["slot"];
  readonly apiKey: string;
  readonly ontology: OntologyFile;
  readonly decisions: DecisionEntry[];
  readonly certified: Concept[];
  readonly relationTypeLines: string[];
  readonly modelFingerprint: string;
  /** v3.7 W5：历史补料发送/重试前重查（组合根注入；缺省视为通过）。 */
  readonly historyRecheck?: DocumentPlanContext["historyRecheck"];
}): Promise<{
  readonly succeededPlanHashes: Record<string, string>;
  readonly truncatedPlanHashes: Record<string, string>;
  readonly succeededPlansCount: number;
}> {
  const preferencePrefix = input.ontology.ai_preferences?.discovery_prompt_prefix ?? "";
  const promptVer = computeDiscoveryPromptVer({
    preferencePrefix,
    relationTypeLines: input.relationTypeLines,
  });
  const processCtx = {
    slot: input.slot,
    apiKey: input.apiKey,
    ontology: input.ontology,
    decisions: input.decisions,
    certified: input.certified,
    relationTypeLines: input.relationTypeLines,
    preferencePrefix,
    runId: input.runId,
    llm: { callLlm: input.callLlm, auditor: input.auditor },
    persistDeps: { store: input.store, piiGuard: input.piiGuard, runId: input.runId },
    chunkCache: {
      modelId: input.modelFingerprint,
      promptVer,
      bypassRead: input.request.force === true,
    },
    historyRecheck: input.historyRecheck,
  };
  const planQueue = [...input.plans];
  const succeededPlanHashes: Record<string, string> = {};
  const truncatedPlanHashes: Record<string, string> = {};
  let succeededPlansCount = 0;
  const workerCount = Math.min(DISCOVERY_CONCURRENCY, planQueue.length);

  try {
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        for (let plan = planQueue.shift(); plan; plan = planQueue.shift()) {
          const result = await executeDocumentPlan(plan, { ...processCtx, store: input.store });
          input.totals.processed += 1;
          input.totals.pendingAdded += result.pendingAdded;
          input.totals.clustersAdded += result.clustersAdded;
          input.totals.pendingRelationsAdded += result.pendingRelationsAdded;
          input.totals.filtered += result.filtered;
          input.totals.failedBatches += result.failedBatches;
          input.totals.repairedBatches += result.repairedBatches;
          input.totals.truncatedBatches += result.truncatedBatches;
          if (result.failedBatches === 0) {
            // 完成水位携带本次历史资格指纹（无补料任务与既有 plain contentHash 语义一致）。
            succeededPlanHashes[plan.documentId] = plan.historyWatermarkHash ?? plan.contentHash;
            succeededPlansCount += 1;
          } else if (result.truncatedBatches > 0) {
            truncatedPlanHashes[plan.documentId] = encodeTruncatedWatermark(
              input.modelFingerprint,
              plan.contentHash,
            );
          }
        }
      }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "发现管线执行失败";
    finishDiscoveryRun(
      input.store,
      input.runId,
      "failed",
      input.totals,
      input.documents.map((doc) => doc.document.id),
      { ...input.processedHashes },
      message,
    );
    if (input.request.scope === "document" && input.documents[0]) {
      recordSingleDocDiscoveryOutcome(input.store, {
        runId: input.runId,
        documentId: input.documents[0].document.id,
        relativePath: input.documents[0].document.relative_path,
        ok: false,
        reason: summarizeDocFailureReason(err),
      });
    }
    throw err;
  }

  return { succeededPlanHashes, truncatedPlanHashes, succeededPlansCount };
}
