import { createHash } from "node:crypto";
import { buildEvidenceGroupUserMessage } from "./evidence-group-llm.js";
import type { EvidenceCandidateUnit } from "./evidence-recall.js";

/**
 * v3.7 W3 fix5 发送准备与稳定摘要（自 `evidence-analyze.ts` 拆出以守单文件红线）：
 * - `guardForSend`：许可/源/PII 重查 + PiiGuard 守卫（skip → null 零发送；redact →
 *   实际脱敏文本出站）；每次调用（含重试）都全量复查；
 * - `computeStableSentDigest`：按 evidence ID 排序后的逐成员「编号|实际脱敏文本」
 *   独立哈希 + PII 策略哈希——与请求编号次序、围栏随机 nonce、消息拼装完全解耦：
 *   同集合重排 → 同摘要（UI-R9-02 重排去重）；换模型/提示词/脱敏配置 → 不同摘要
 *   （跨模型复算区分，ABA 改回不复活）。
 */

export interface PreparedSend {
  readonly message: string;
  readonly shortIds: ReadonlyMap<string, string>;
}

/** 送模被阻断（许可重查失败）内部信号：编排层转为 blocked_pre_send 结果。 */
export class EvidenceSendBlockedError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export interface GuardForSendDeps {
  readonly slot: { readonly base_url: string };
  readonly recheckBeforeSend: (units: readonly EvidenceCandidateUnit[]) => void;
  readonly guardText: (
    text: string,
    endpointBaseUrl: string,
  ) => { action: "allow_plain" | "redact" | "skip"; text: string; hit_summary: string };
}

/** PII 守卫 + 许可重查（每次发送前，含重试）；skip 返回 null（零发送）。 */
export function guardForSend(
  units: readonly EvidenceCandidateUnit[],
  deps: GuardForSendDeps,
): PreparedSend | null {
  try {
    deps.recheckBeforeSend(units);
  } catch (error) {
    throw new EvidenceSendBlockedError(
      error instanceof Error ? error.message : "送模前重查失败，零发送",
    );
  }
  const raw = buildEvidenceGroupUserMessage(units);
  const decision = deps.guardText(raw.message, deps.slot.base_url);
  if (decision.action === "skip") return null;
  const sentText = decision.action === "redact" ? decision.text : raw.message;
  return { message: sentText, shortIds: raw.shortIds };
}

/** fix5 稳定输出版本摘要（重排幂等；PII 策略哈希参与——脱敏配置变化即重算）。 */
export function computeStableSentDigest(
  units: readonly EvidenceCandidateUnit[],
  piiPolicyHash: string,
): string {
  const memberParts = [...units]
    .sort((a, b) => (a.evidenceId < b.evidenceId ? -1 : 1))
    .map((unit) => `${unit.evidenceId}|${unit.text}`);
  return createHash("sha256")
    .update(`${memberParts.join("\n")}\npii:${piiPolicyHash}`)
    .digest("hex");
}

/** 输出版本（模型指纹|提示词版本|稳定摘要，16 位截断与既有口径一致）。 */
export function computeEvidenceOutputVer(
  modelFingerprint: string,
  promptVer: string,
  stableSentDigest: string,
): string {
  return createHash("sha256")
    .update(`${modelFingerprint}|${promptVer}|${stableSentDigest}`)
    .digest("hex")
    .slice(0, 16);
}

/** 实际送模集合哈希：排序后的身份五元组（含观察序号与内容哈希，重排不变）。 */
export function computeEvidenceInputSetHashUnits(units: readonly EvidenceCandidateUnit[]): string {
  const identities = units
    .map(
      (unit) =>
        `${unit.evidenceId}|${unit.sourceSequence}|${unit.contentHash}|${unit.startLine}-${unit.endLine}|${unit.rangeHash}`,
    )
    .sort();
  return createHash("sha256").update(identities.join("\n")).digest("hex");
}
