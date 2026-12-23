import { createHash } from "node:crypto";
import { CheesesError, type EVIDENCE_EVENT_TYPES } from "@cheeses/shared";
import type { EvidenceGroupStore } from "../../core/collab-evidence-group-ops.js";
import {
  EVIDENCE_GROUP_FIXED_RATIONALE,
  EVIDENCE_GROUP_FIXED_TOPIC,
  type EvidenceLlmSlot,
  buildEvidenceGroupUserMessage,
  callEvidenceGroupProposals,
} from "./evidence-group-llm.js";
import { validateEvidenceProposals } from "./evidence-group-validate.js";
import {
  EvidenceSendBlockedError,
  type PreparedSend,
  computeEvidenceInputSetHashUnits as computeEvidenceInputSetHash,
  computeEvidenceOutputVer as computeOutputVer,
  computeStableSentDigest,
  guardForSend,
} from "./evidence-send-guard.js";

export { computeEvidenceInputSetHash };
import { fitUnitsToPromptBudget } from "./evidence-prompt-budget.js";
import type { EvidenceCandidateUnit, EvidenceStartInput } from "./evidence-recall.js";

type EvidenceEventType = (typeof EVIDENCE_EVENT_TYPES)[number];

/**
 * v3.7 W3 F2 证据组分析编排（UI-R9-02 / ADR-120 / ADR-122 接缝）：
 * - **每起点一份独立输入一次送模**（UI-R24-05）：每次调用（含重试）前经注入重查函数
 *   核验许可代次、身份与原文实时状态；任何失败零发送；
 * - PiiGuard 复用现有判定：每次发送前对整份消息守卫，重试发送 **PiiGuard 实际处理后
 *   的文本**；输出版本的脱敏分量取**实际发送文本**摘要（hit_summary 不代表内容）；
 * - 输入集合哈希按实际喂给模型的去重集合（证据编号+观察序号+内容哈希+定位+范围哈希，
 *   排序后哈希）；完成水位按 `(集合哈希, 输出版本)` 独立判定，旧文档水位与分块缓存
 *   不可代替，换模型或提示词自动重算；
 * - 已有完成水位 → 零重发；模型输出作废或校验存在伪造/错摘 → 不写完成水位；
 *   合法无组（显式 `{"groups":[]}`）记完成；组、成员、事件候选与水位同一事务（故障整体
 *   回滚）；W4 起完成的组随模型建议落事件候选（程序状态机核验），同成员快照的重复
 *   提案走同组更新只补事件不另开组；撤权或变化的输入不得借旧回答落库（落库前重查）。
 */

/** PII 守卫判定（与 `PiiGuard.guard` 判别联合同形；经注入避免跨域深导）。 */
interface EvidencePiiDecision {
  readonly action: "allow_plain" | "redact" | "skip";
  readonly text: string;
  readonly hit_summary: string;
}

export interface EvidenceAnalysisDeps {
  readonly groupStore: EvidenceGroupStore;
  readonly slot: EvidenceLlmSlot;
  readonly apiKey: string;
  /** 模型指纹（组合根经 ai 门面 computeDiscoveryModelFingerprint 计算）。 */
  readonly modelFingerprint: string;
  readonly promptVer: string;
  readonly timeoutMs?: number;
  readonly callLlm: (args: {
    readonly slot: EvidenceLlmSlot;
    readonly apiKey: string;
    readonly messages: ReadonlyArray<{ role: "system" | "user" | "assistant"; content: string }>;
    readonly timeoutMs?: number;
    readonly responseFormat?: { readonly type: "json_object" };
  }) => Promise<{ readonly content: string; readonly finish_reason: string }>;
  /**
   * 送模前重查（容量削位后、以**实际发送集合**调用）：许可代次、身份、范围、原文实时
   * 状态；抛错即零发送（本次输入不完成）。
   */
  readonly recheckBeforeSend: (units: readonly EvidenceCandidateUnit[]) => void;
  /** 落库前重查：撤权或输入变化不得借旧回答落库；抛错即零写入（同样以实际发送集合）。 */
  readonly recheckBeforePersist: (units: readonly EvidenceCandidateUnit[]) => void;
  /** 多行范围哈希复算（错摘录硬检）。 */
  readonly verifyMemberRange: (unit: EvidenceCandidateUnit) => boolean;
  readonly isVisible: (documentId: string) => boolean;
  readonly guardText: (text: string, endpointBaseUrl: string) => EvidencePiiDecision;
  /**
   * fix6：整篇文档级 skip_document 门（最新完整文件原文 + 真实 PiiGuard、失败关闭）。
   * 命中文档的任何段不得进入出站/组/水位；缺省（纯单测）不启用，真实装配始终提供。
   */
  readonly piiWholeDocSkip?: (documentId: string) => boolean;
  /** fix5：PII 策略哈希（computePiiPolicyHash 口径）参与输出版本——脱敏配置变化即重算。 */
  readonly piiPolicyHash?: string;
  readonly now?: string;
}

export type EvidenceAnalysisOutcome =
  | {
      readonly status:
        | "blocked_pre_send"
        | "pii_skipped"
        | "model_invalid"
        | "already_completed"
        | "persist_blocked"
        | "oversized_start";
      readonly reason: string;
      readonly inputSetHash?: string;
      readonly outputVer?: string;
    }
  | {
      readonly status: "done";
      readonly inputSetHash: string;
      readonly outputVer: string;
      readonly groupIds: readonly string[];
      readonly rejections: readonly { reason: string; detail: string }[];
      readonly duplicatesDropped: number;
      /** 完成水位是否已记（存在伪造/错摘等拒绝时不记，留待补跑）。 */
      readonly completed: boolean;
    };

/**
 * 单份独立输入（一个起点）的证据组分析：一次送模、程序硬检、同事务落库。
 * 供作业执行器与手动补跑共用入口；完成水位按本输入集合独立记录。
 */
export async function analyzeEvidenceInput(
  input: EvidenceStartInput,
  deps: EvidenceAnalysisDeps,
): Promise<EvidenceAnalysisOutcome> {
  const now = deps.now ?? new Date().toISOString();
  // 1. 实际送模集合（输入内按证据编号防御性去重并保序，起点恒首位）。
  const byId = new Map<string, EvidenceCandidateUnit>();
  for (const unit of input.units) byId.set(unit.evidenceId, unit);
  let units: EvidenceCandidateUnit[] = [...byId.values()];

  // 1.2 fix6（P0）：**整篇文档级 skip_document 守卫**——以最新完整文件原文（经
  // `piiWholeDocSkip` 门，真实 `guardIgnoringLoopback`、失败关闭）逐文档判定；单篇内
  // 非召回段的命中同样跳过整篇（fix6 跨段负例）。起点文档命中 → 整份输入零发送；
  // 候选文档命中 → 该文档任何段不得出站；剔除后不足两段 → 不发送。出站 redact 仍由
  // guardForSend 对实际消息执行。
  const startDocId = units[0]?.documentId ?? "";
  const skippedDocs = new Set<string>();
  for (const documentId of new Set(units.map((unit) => unit.documentId))) {
    if (deps.piiWholeDocSkip?.(documentId)) skippedDocs.add(documentId);
  }
  units = units.filter((unit) => !skippedDocs.has(unit.documentId));
  if (skippedDocs.has(startDocId) || units.length < 2) {
    return {
      status: "pii_skipped",
      reason: "PII 策略命中 skip_document，零发送",
      inputSetHash: computeEvidenceInputSetHash([...byId.values()]),
    };
  }

  // 1.5 容量硬门禁（UI-R24-05，fix3）：以真实消息装配测量，超预算整段减末位候选；
  // 起点自身超预算 → 放弃整份输入（原因「原段过长，未分析」，绝不截断原文）；削位后
  // 不足两段 → 不发送。哈希与水位只按**实际发送集合**计算（同集合同版本重排幂等）。
  const fit = fitUnitsToPromptBudget(
    units,
    (budgetUnits) => buildEvidenceGroupUserMessage(budgetUnits).message,
  );
  if (fit.oversizedStart || (fit.units.length < 2 && units.length >= 2)) {
    return {
      status: "oversized_start",
      reason: "原段过长，未分析",
      inputSetHash: computeEvidenceInputSetHash(units),
    };
  }
  units = [...fit.units];
  const inputSetHash = computeEvidenceInputSetHash(units);

  // 2. 首次守卫 + 完成水位：同集合同输出版本零重发（手动补跑只补未完成输入）。
  // fix5：稳定摘要按 evidence ID 排序逐成员脱敏文本独立计算（重排幂等）。
  const stableSentDigest = computeStableSentDigest(units, deps.piiPolicyHash ?? "");
  let prepared: PreparedSend;
  try {
    const guarded = guardForSend(units, deps);
    if (guarded === null) {
      return { status: "pii_skipped", reason: "PII 策略命中 skip_document，零发送", inputSetHash };
    }
    prepared = guarded;
  } catch (error) {
    if (error instanceof EvidenceSendBlockedError) {
      return { status: "blocked_pre_send", reason: error.reason, inputSetHash };
    }
    throw error;
  }
  const outputVer = computeOutputVer(deps.modelFingerprint, deps.promptVer, stableSentDigest);
  if (deps.groupStore.hasCompletionWatermark(inputSetHash, outputVer)) {
    return { status: "already_completed", reason: "该输入集合已完成分析", inputSetHash, outputVer };
  }

  // 3. 送模（**单层调用，无内嵌重试**）：每次调用的许可/源/PII 复查在 guardForSend
  // 内完成；重试统一由作业执行器按输入级总尝试次数（≤3）控制——重试即重新走完整
  // 分析（含全部重查），多层计数合并为一次。
  const call = await callEvidenceGroupProposals(prepared.message, prepared.shortIds, units, {
    callLlm: deps.callLlm,
    slot: deps.slot,
    apiKey: deps.apiKey,
    timeoutMs: deps.timeoutMs,
  });
  if (call.status === "invalid") {
    return {
      status: "model_invalid",
      reason: "结构化输出或覆盖性核验非法，本份作废（计入总尝试次数）",
      inputSetHash,
      outputVer,
    };
  }

  // 4. 程序硬检：伪造/错摘/越权/项目冲突/错误目标逐项剔除并留机器原因。
  const shortToReal = new Map(
    [...call.shortIds].map(([evidenceId, shortId]) => [shortId, evidenceId]),
  );
  const validation = validateEvidenceProposals(call.proposals, {
    resolveShortId: (shortId) => {
      const evidenceId = shortToReal.get(shortId);
      if (!evidenceId) return null;
      return byId.get(evidenceId) ?? null;
    },
    verifyMemberRange: deps.verifyMemberRange,
    isVisible: deps.isVisible,
    anchorEvidenceId: units[0]?.evidenceId ?? "",
  });

  // 5. 落库前重查（撤权或输入变化不得借旧回答落库）；异常零写入。
  try {
    deps.recheckBeforePersist(units);
  } catch (error) {
    return {
      status: "persist_blocked",
      reason: error instanceof CheesesError ? error.message : "落库前重查失败，零写入",
      inputSetHash,
      outputVer,
    };
  }

  // 6. **整份退回**：本轮存在任何拒绝（伪造/错摘/越权/冲突/目标错误）→ 不落组也不记
  // 完成水位（脏组绝不能标 analyzed；含真编号与未送编号的混合响应整份作废），留待
  // 清洁响应补跑。仅全清洁时同事务写组 + 成员 + 事件候选 + 完成水位（合法无组只记
  // 完成水位）。
  // fix5：先验后去重的**库内集合精确判同**——与既有组同成员快照的提案走 **W4 同组更新**
  //（同一观察的补充更新原组不另开组，只按对去重补事件并记完成水位）；新成员快照才建组。
  const completed = validation.rejected.length === 0;
  let groupIds: string[] = [];
  if (completed) {
    const snapshotMap = deps.groupStore.listGroupMemberSnapshotMap();
    const anchorEvidenceId = units[0]?.evidenceId ?? "";
    const completions: EvidenceGroupStoreRecord[] = [];
    const updates: EvidenceGroupStoreUpdate[] = [];
    for (const group of validation.accepted) {
      const snapshotKey = [...group.memberEvidenceIds].sort().join("|");
      const existingGroupId = snapshotMap.get(snapshotKey);
      if (existingGroupId != null) {
        // 与 completions 同口径：起点不在成员内的组（合法提案，不含 E1）没有新观察主张，
        // 不补事件只随本轮记完成水位——绝不以越组 source 触发伪造拒绝卡死该输入集合。
        if (anchorEvidenceId !== "" && group.memberEvidenceIds.includes(anchorEvidenceId)) {
          updates.push({
            groupId: existingGroupId,
            eventType: group.eventType,
            sourceEvidenceId: anchorEvidenceId,
            targetEvidenceId: group.eventType === "observed" ? null : group.targetEvidenceId,
          });
        }
        continue;
      }
      completions.push({
        topic: EVIDENCE_GROUP_FIXED_TOPIC,
        target_evidence_id: group.targetEvidenceId,
        rationale: EVIDENCE_GROUP_FIXED_RATIONALE,
        member_evidence_ids: group.memberEvidenceIds,
        model_id: deps.modelFingerprint,
        prompt_ver: deps.promptVer,
        event:
          anchorEvidenceId !== "" && group.memberEvidenceIds.includes(anchorEvidenceId)
            ? { event_type: group.eventType, source_evidence_id: anchorEvidenceId }
            : null,
      });
    }
    if (completions.length > 0 || updates.length > 0) {
      // 复核返修：整轮单事务、**水位只写一次**——此前混合响应同轮先后走两个事务，
      // 先写的水位让更新路径复查命中、更新事件被静默丢弃（同版本重试永远补不上）。
      const round = deps.groupStore.recordGroupRound(
        completions,
        updates,
        inputSetHash,
        outputVer,
        now,
      );
      groupIds = [...round.groupIds];
    } else {
      // 合法无组（或全部与既有组判同且无可补事件）：只记完成水位（重发零次）。
      deps.groupStore.recordCompletionOnly(inputSetHash, outputVer, now);
    }
  }

  return {
    status: "done",
    inputSetHash,
    outputVer,
    groupIds,
    rejections: validation.rejected.map(({ reason, detail }) => ({ reason, detail })),
    duplicatesDropped: validation.duplicatesDropped,
    completed,
  };
}

type EvidenceGroupStoreRecord = {
  topic: string;
  target_evidence_id: string;
  rationale: string;
  member_evidence_ids: readonly string[];
  model_id: string;
  prompt_ver: string;
  event: { event_type: EvidenceEventType; source_evidence_id: string } | null;
};

type EvidenceGroupStoreUpdate = {
  groupId: string;
  eventType: EvidenceEventType;
  sourceEvidenceId: string;
  targetEvidenceId: string | null;
};

/** 结果四分类（契约 01 AC-R9-16 / UI-R9-01；原因脱敏，不含原句）。 */
const EVIDENCE_JOB_CATEGORIES = [
  "no_model",
  "unauthorized",
  "no_match",
  "failed",
  "completed",
] as const;
type EvidenceJobCategory = (typeof EVIDENCE_JOB_CATEGORIES)[number];

/** 结果 → 四分类映射（已完成跳过不归失败 fix4；拒绝非空归失败 fix5）。 */
function categorizeEvidenceOutcome(outcome: EvidenceAnalysisOutcome): EvidenceJobCategory {
  if (outcome.status === "done") {
    // fix5：存在任何拒绝（目标无效/伪造/错摘等）→ 失败（重试），绝不误归 no_match
    // 跳过成功——完整完成条件未满足（ADR-120）。
    if (outcome.rejections.length > 0) return "failed";
    return outcome.groupIds.length > 0 ? "completed" : "no_match";
  }
  if (outcome.status === "already_completed") return "completed";
  if (outcome.status === "blocked_pre_send") return "unauthorized";
  return "failed";
}

/** 单份输入结果（作业执行器汇总与设置回执共用；原因脱敏）。 */
export interface EvidenceJobInputResult {
  readonly startDocumentId: string;
  readonly status: EvidenceAnalysisOutcome["status"];
  readonly category: EvidenceJobCategory;
  readonly reason: string;
  readonly groupIds: readonly string[];
  readonly rejectionReasons: readonly string[];
}

/** 排队回执（实数；异步入队完成后返回）。 */
export interface EvidenceEnqueueReceipt {
  readonly queued: number;
  readonly deduplicated: number;
  readonly reason: string;
}

/** 结果 → 单份输入结果（作业执行器汇总口径；原因脱敏，不含原句与模型输出）。 */
export function toEvidenceJobInputResult(
  outcome: EvidenceAnalysisOutcome,
  startDocumentId: string,
): EvidenceJobInputResult {
  return {
    startDocumentId,
    status: outcome.status,
    category: categorizeEvidenceOutcome(outcome),
    reason: outcome.status === "done" ? "" : outcome.reason,
    groupIds: outcome.status === "done" ? outcome.groupIds : [],
    rejectionReasons:
      outcome.status === "done" ? outcome.rejections.map((r) => r.reason) : [outcome.reason],
  };
}
