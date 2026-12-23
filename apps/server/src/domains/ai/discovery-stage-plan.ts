import type { Concept } from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { PolicyEgress } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import {
  type DiscoveryHistorySupplementProvider,
  type DiscoveryHistorySupplementRef,
  type DocumentProcessPlan,
  type RunTotals,
  oncePerRunSupplementProvider,
  planDocumentChunks,
} from "./discovery-run-types.js";
import { retrieveGroundingConcepts } from "./grounding-retriever.js";
import type { PiiGuard } from "./pii-guard.js";
import { chunkMarkdownByHeadings } from "./prompt-fence.js";
import { encodeHistorySupplementWatermark, encodePiiSkippedWatermark } from "./watermark.js";

/**
 * 阶段 3：逐篇出域计划（切块 + 参考词表 + PII 策略守卫与审计）。
 * v3.7 W5：历史补料按块预解析后以同步查表进入切块；整轮只允许一个短编号映射。
 */

export async function buildDiscoveryChunkPlansStage(input: {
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
  /** v3.7 W5：历史补料提供器（直接/后台共用；缺省零补料，既有行为零变化）。 */
  readonly historySupplement?: DiscoveryHistorySupplementProvider;
  /** v3.7 W5：本轮历史资格指纹（按文档判定；完成水位携带，授权状态变化回流一次）。 */
  readonly historyWatermarkFor?: (documentId: string) => string | null;
}): Promise<{
  readonly plans: DocumentProcessPlan[];
  readonly skippedPlanHashes: Record<string, string>;
}> {
  const plans: DocumentProcessPlan[] = [];
  const skippedPlanHashes: Record<string, string> = {};
  const piiConfig = input.security?.getPiiConfig();
  const piiSkipForCloud = Boolean(
    piiConfig?.enabled_for_cloud && piiConfig.mode === "skip_document",
  );
  const resolveHistorySupplement = input.historySupplement
    ? oncePerRunSupplementProvider(input.historySupplement)
    : null;

  for (const runtime of input.candidates) {
    // 补料提供器按块预解析（计划期顺序执行，首块命中即整轮唯一），再同步查表进切块。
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
      resolveHistory: ({ chunkStartLine }) => historyByStartLine.get(chunkStartLine) ?? null,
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
      const historyFingerprint = input.historyWatermarkFor?.(runtime.document.id) ?? null;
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
