import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { groundDiscoveryOutputForHistory } from "./discovery-history-ground.js";
import type { ChunkCallUnit, DiscoveryHistorySupplementRef } from "./discovery-run-types.js";
import type { LlmDiscoveryOutput } from "./prompt-fence.js";

/**
 * v3.7 W5 历史补料的调用期守卫（自 discovery-llm-call 拆出的物理模块）：
 * - 逐次复核：每次实际调用前/返回后/采纳前各一次；缺重核器即 blocked（fail-closed），
 *   任一次失效 → history_blocked 终止本段（旧响应与全部重试弃用，不推进完成水位）；
 * - 采纳前确定性核验（缓存/聚类/持久化之前）：概念/关系/归并逐字段要求当前笔记原文
 *   逐字支持，无据候选丢弃并落审计（绝不静默；无补料块原样返回，既有行为零变化）。
 */

export type HistoryApproval =
  | { readonly kind: "none" }
  | { readonly kind: "approved"; readonly block: string }
  | { readonly kind: "blocked" };

/** 逐次复核入口；缺重核器即 blocked（fail-closed）。 */
export async function approveHistory(
  unit: ChunkCallUnit,
  ctx: {
    readonly historyRecheck?: (
      supplement: DiscoveryHistorySupplementRef,
    ) => Promise<DiscoveryHistorySupplementRef | null>;
  },
): Promise<HistoryApproval> {
  if (!unit.historySupplement) return { kind: "none" };
  if (!ctx.historyRecheck) return { kind: "blocked" };
  const fresh = await ctx.historyRecheck(unit.historySupplement);
  return fresh ? { kind: "approved", block: fresh.referenceBlock } : { kind: "blocked" };
}

export function historyBlockedResult(
  unit: ChunkCallUnit,
  deps: { readonly auditor: DiscoveryRunAuditor },
): { status: "history_blocked"; output: null } {
  deps.auditor.appendLlmAudit(
    unit,
    "error",
    "历史补料复核失效或缺失重核器，本段终止：旧响应与全部重试弃用，不推进完成水位",
  );
  return { status: "history_blocked", output: null };
}

export function adoptHistoryGrounded(
  unit: ChunkCallUnit,
  output: LlmDiscoveryOutput,
  deps: { readonly auditor: DiscoveryRunAuditor },
): LlmDiscoveryOutput {
  if (!unit.historySupplement) return output;
  const result = groundDiscoveryOutputForHistory(output, unit.chunk.verify_text);
  const dropped = result.droppedConcepts + result.droppedRelations + result.droppedClusters;
  if (dropped > 0) {
    deps.auditor.appendLlmAudit(
      unit,
      "error",
      `历史出站确定性核验：${dropped} 个候选缺当前原文逐字依据被丢弃（概念 ${result.droppedConcepts}、关系 ${result.droppedRelations}、归并 ${result.droppedClusters}）；当前笔记无可提炼事实时输出即空数组`,
    );
  }
  return result.output;
}
