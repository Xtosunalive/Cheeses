import type { AuthContext } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * TALOS 风险门共享辅助（从 talos-gate.ts 抽出保持宿主 ≤400 行，AGENTS §3；
 * 仅 governance 域内消费）。
 */

/** 解析概念对所属域并集（relation 类动作派单与审批权判定用）。 */
export function resolveConceptPairDomains(
  store: Pick<ReadModelStore, "getConceptById">,
  srcId?: string,
  tgtId?: string,
): string[] {
  const srcDomains = srcId ? (store.getConceptById(srcId)?.concept.domain_ids ?? []) : [];
  const tgtDomains = tgtId ? (store.getConceptById(tgtId)?.concept.domain_ids ?? []) : [];
  return [...new Set([...srcDomains, ...tgtDomains])];
}
