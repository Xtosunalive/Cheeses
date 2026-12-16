import type { Concept } from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { PolicyEgress } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  planDocumentChunks,
} from "./discovery-run-types.js";
import { retrieveGroundingConcepts } from "./grounding-retriever.js";
import type { PiiGuard } from "./pii-guard.js";
import { encodePiiSkippedWatermark } from "./watermark.js";

/** 阶段 3：逐篇出域计划（切块 + 参考词表 + PII 策略守卫与审计）。 */
export function buildDiscoveryChunkPlansStage(input: {
  readonly store: ReadModelStore;
  readonly security: LocalSecurityManager | undefined;
  readonly piiGuard: PiiGuard;
  readonly auditor: DiscoveryRunAuditor;
  readonly candidates: readonly RuntimeDocument[];
  readonly certified: readonly Concept[];
  readonly slotBaseUrl: string;
  readonly egress: PolicyEgress;
  readonly piiPolicyHash: string;
  readonly totals: RunTotals;
}): {
  readonly plans: DocumentProcessPlan[];
  readonly skippedPlanHashes: Record<string, string>;
} {
  const plans: DocumentProcessPlan[] = [];
  const skippedPlanHashes: Record<string, string> = {};
  const piiConfig = input.security?.getPiiConfig();
  const piiSkipForCloud = Boolean(
    piiConfig?.enabled_for_cloud && piiConfig.mode === "skip_document",
  );

  for (const runtime of input.candidates) {
    const plan = planDocumentChunks(runtime, input.slotBaseUrl, input.piiGuard, {
      resolveForChunk: (chunkText) =>
        retrieveGroundingConcepts({
          store: input.store,
          certified: [...input.certified],
          docRuntime: runtime,
          chunkText,
          egress: input.egress,
          piiSkipForCloud,
        }).referenceBlock,
    });
    if (plan.skipped) {
      input.totals.piiSkipped += 1;
      if (input.piiPolicyHash.length > 0) {
        skippedPlanHashes[runtime.document.id] = encodePiiSkippedWatermark(
          runtime.document.content_hash,
          input.piiPolicyHash,
        );
      }
      input.auditor.appendPiiAudit(
        "skipped",
        runtime.document.id,
        `含敏感项按策略自动跳过（${plan.piiHitSummary}）`,
      );
      continue;
    }
    if (plan.plan) {
      plans.push(plan.plan);
      input.totals.piiRedacted += plan.plan.piiRedactedCount;
      if (plan.plan.piiRedactedCount > 0) {
        input.auditor.appendPiiAudit(
          "ok",
          runtime.document.id,
          `自动脱敏 ${plan.plan.piiRedactedCount} 处后发送（回包当次还原）`,
        );
      }
    }
  }
  return { plans, skippedPlanHashes };
}
