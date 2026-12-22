import type { EvidenceCandidateUnit, EvidenceStartInput } from "./evidence-recall.js";

/**
 * v3.7 W3 UI-R24-05 容量硬门禁（fix3 落实；自编排层拆出的独立行为模块）：
 * - 保守内容上限：含围栏边界行与标题行、预留模型输出（参考旧 discovery 6000 字符、
 *   本机 4096 上下文），对**最终发送给模型的消息长度**硬门禁；
 * - 超量先**整段减末位候选**（起点恒保留），绝不截断原文；
 * - 起点自身超预算 → 整份输入放弃，原因固定「原段过长，未分析」（不发送、不记水位）；
 * - 削位后不足两段（起点+至少 1 跨篇候选）→ 不发送；
 * - 仅对**实际发出的集合**计算哈希与水位（同集合同版本重排幂等由编排层保证）。
 */

/** 发送消息总字符预算（含围栏边界/标题行与输出预留；待试验参数，变更须验收重测）。 */
const EVIDENCE_PROMPT_CHAR_BUDGET = 6000;

export interface EvidencePromptFitResult {
  /** 削位后的实际发送单元（起点恒首位；按原顺序保留）。 */
  readonly units: readonly EvidenceCandidateUnit[];
  /** 因超预算被整段减去的末位候选数。 */
  readonly demotedLastCount: number;
  /** true = 起点自身即超预算（放弃整份输入，不发送、不截断）。 */
  readonly oversizedStart: boolean;
}

/**
 * 容量硬门禁：以真实装配函数反复测量最终消息长度，超预算整段减末位候选；
 * 只剩起点仍超预算 → oversizedStart（调用方放弃输入，原因「原段过长，未分析」）。
 * `buildMessage` 由编排层注入（保证测得长度与真实调用逐字节一致）。
 */
export function fitUnitsToPromptBudget(
  units: readonly EvidenceCandidateUnit[],
  buildMessage: (units: readonly EvidenceCandidateUnit[]) => string,
): EvidencePromptFitResult {
  if (units.length === 0) {
    return { units, demotedLastCount: 0, oversizedStart: false };
  }
  // 起点自身必须可容纳（含围栏与标题）：超预算即整份放弃，绝不截断原文。
  if (buildMessage([units[0]!]).length > EVIDENCE_PROMPT_CHAR_BUDGET) {
    return { units: [units[0]!], demotedLastCount: units.length - 1, oversizedStart: true };
  }
  let kept = [...units];
  let demotedLastCount = 0;
  while (kept.length > 1 && buildMessage(kept).length > EVIDENCE_PROMPT_CHAR_BUDGET) {
    kept = kept.slice(0, -1);
    demotedLastCount += 1;
  }
  return { units: kept, demotedLastCount, oversizedStart: false };
}
