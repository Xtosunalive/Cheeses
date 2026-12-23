import type { EVIDENCE_EVENT_TYPES, EvidenceGroupProposal } from "@cheeses/shared";
import type { EvidenceCandidateUnit } from "./evidence-recall.js";

/**
 * v3.7 W3 F2 候选组成员校验（UI-R9-02 / ADR-120 / AC-R24-02 人工验收）：
 * - 程序按**实际送模集合**硬检：伪造编号（不在本次映射内）、错摘录（多行范围哈希
 *   复算不一致）、越权成员（当前身份不可见）、显式项目冲突（整组两个不同显式项目）、
 *   错误目标（target 不在幸存成员内）逐项剔除并留机器原因；剔除后不足 2 成员整组作废；
 * - 跨库混组由写入层复合外键兜底，映射集合本身同库，程序侧仍按编号解析时复核；
 * - 重排与跨起点重复提案按「排序后成员快照 + 目标」静默去重（程序归一化，不算故障）；
 * - 事件类型合法性已由 `EvidenceGroupProposalSchema` 硬拦（未注册类型在 Schema 拒绝）；
 *   程序绝不执行纠正或任何替代动作——W4 起事件候选随组落库，但只经程序状态机
 *   核验留痕（structurally_valid 只表可追溯），不据模型说法改写任何记录。
 */

/** 机器可读拒绝原因（固定枚举，写入作业结果与日志，不含任何原句内容）。 */
const EVIDENCE_REJECTION_REASONS = [
  "EVIDENCE_MEMBER_FORGED",
  "EVIDENCE_MEMBER_RANGE_MISMATCH",
  "EVIDENCE_MEMBER_HIDDEN",
  "EVIDENCE_PROJECT_CONFLICT",
  "EVIDENCE_TARGET_INVALID",
  "EVIDENCE_GROUP_TOO_SMALL",
  "EVIDENCE_SELF_REFERENCE",
] as const;
type EvidenceRejectionReason = (typeof EVIDENCE_REJECTION_REASONS)[number];

export interface EvidenceProposalValidationDeps {
  /** 短编号 → 候选单元（仅本次实际送模集合可解析；越出集合即伪造）。 */
  resolveShortId(shortId: string): EvidenceCandidateUnit | null;
  /** 多行范围哈希复算（组合根实时回源并按统一口径重算；一致 true）。 */
  verifyMemberRange(unit: EvidenceCandidateUnit): boolean;
  isVisible(documentId: string): boolean;
  /** 变更起点（E1）的真实证据编号：corrected 自指禁止。 */
  anchorEvidenceId: string;
}

interface AcceptedEvidenceGroup {
  readonly topic: string;
  readonly targetEvidenceId: string;
  readonly rationale: string;
  readonly memberEvidenceIds: readonly string[];
  readonly eventType: (typeof EVIDENCE_EVENT_TYPES)[number];
}

interface RejectedEvidenceProposal {
  readonly reason: EvidenceRejectionReason;
  readonly detail: string;
  /** 参与比较的成员快照（真实证据编号；不含原句）。 */
  readonly memberEvidenceIds: readonly string[];
}

export interface EvidenceProposalValidation {
  readonly accepted: readonly AcceptedEvidenceGroup[];
  readonly rejected: readonly RejectedEvidenceProposal[];
  /** 去重后丢弃的重复提案数（程序归一化，不算故障）。 */
  readonly duplicatesDropped: number;
}

/** 校验一个提案：逐成员剔除并留原因；幸存不足 2 整组作废。 */
function validateOneProposal(
  proposal: EvidenceGroupProposal,
  deps: EvidenceProposalValidationDeps,
): { accepted: AcceptedEvidenceGroup | null; rejections: RejectedEvidenceProposal[] } {
  const rejections: RejectedEvidenceProposal[] = [];
  const resolved: EvidenceCandidateUnit[] = [];

  for (const member of proposal.members) {
    const unit = deps.resolveShortId(member.evidence_id);
    if (!unit) {
      rejections.push({
        reason: "EVIDENCE_MEMBER_FORGED",
        detail: `成员编号 ${member.evidence_id} 不在本次送模集合内`,
        memberEvidenceIds: resolved.map((item) => item.evidenceId),
      });
      continue;
    }
    if (!deps.isVisible(unit.documentId)) {
      rejections.push({
        reason: "EVIDENCE_MEMBER_HIDDEN",
        detail: `成员 ${member.evidence_id} 所属文档当前身份不可见`,
        memberEvidenceIds: [...resolved.map((item) => item.evidenceId), unit.evidenceId],
      });
      continue;
    }
    if (!deps.verifyMemberRange(unit)) {
      rejections.push({
        reason: "EVIDENCE_MEMBER_RANGE_MISMATCH",
        detail: `成员 ${member.evidence_id} 多行范围哈希复算不一致（错摘录）`,
        memberEvidenceIds: [...resolved.map((item) => item.evidenceId), unit.evidenceId],
      });
      continue;
    }
    resolved.push(unit);
  }

  // 整组显式项目冲突：幸存成员出现两个不同非空项目 → 整组作废（无项目不桥接冲突）。
  const explicitProjects = new Set(
    resolved.map((unit) => unit.projectScope).filter((p): p is string => p != null && p !== ""),
  );
  if (explicitProjects.size >= 2) {
    rejections.push({
      reason: "EVIDENCE_PROJECT_CONFLICT",
      detail: "组内成员分属不同显式项目，整组作废",
      memberEvidenceIds: resolved.map((item) => item.evidenceId),
    });
    return { accepted: null, rejections };
  }

  // 剔除后不足两成员先判整组作废（目标校验依赖幸存成员，顺序不可颠倒）。
  if (resolved.length < 2) {
    rejections.push({
      reason: "EVIDENCE_GROUP_TOO_SMALL",
      detail: "剔除无效成员后不足两个成员，整组作废",
      memberEvidenceIds: resolved.map((item) => item.evidenceId),
    });
    return { accepted: null, rejections };
  }

  // 目标必须解析到本次集合成员且幸存（错误目标/越界整组作废，不静默替换）。
  const targetUnit = deps.resolveShortId(proposal.target_ref);
  const survivorIds = new Set(resolved.map((unit) => unit.evidenceId));
  if (!targetUnit || !survivorIds.has(targetUnit.evidenceId)) {
    rejections.push({
      reason: "EVIDENCE_TARGET_INVALID",
      detail: `目标 ${proposal.target_ref} 不是本次集合中幸存的成员编号`,
      memberEvidenceIds: resolved.map((item) => item.evidenceId),
    });
    return { accepted: null, rejections };
  }

  // 来源为变更起点（E1）的明确 corrected 自指禁止（程序拒绝，绝不执行纠正或替代）。
  if (proposal.event_type === "corrected" && targetUnit.evidenceId === deps.anchorEvidenceId) {
    rejections.push({
      reason: "EVIDENCE_SELF_REFERENCE",
      detail: "corrected 提案的目标指向变更起点自身，已拒绝",
      memberEvidenceIds: resolved.map((item) => item.evidenceId),
    });
    return { accepted: null, rejections };
  }

  return {
    accepted: {
      topic: proposal.topic,
      targetEvidenceId: targetUnit.evidenceId,
      rationale: proposal.rationale,
      memberEvidenceIds: resolved.map((unit) => unit.evidenceId),
      eventType: proposal.event_type,
    },
    rejections,
  };
}

/**
 * 全量提案校验入口：**先逐提案硬检、后去重**（去重须校验后做）。
 * - 去重键只取**成员快照**（排序后真实编号）：同成员快照跨起点/换事件类型/换目标
 *   均只记一组，不重复建组；
 * - 自指（组内重复成员编号）由共享 Schema 硬拒；任何 `rejected` 非空表示本轮存在
 *   伪造/错摘/越权/冲突，调用方须整份退回（不落组也不记水位）。
 */
export function validateEvidenceProposals(
  proposals: readonly EvidenceGroupProposal[],
  deps: EvidenceProposalValidationDeps,
): EvidenceProposalValidation {
  const accepted: AcceptedEvidenceGroup[] = [];
  const rejected: RejectedEvidenceProposal[] = [];
  const seenMemberSnapshots = new Set<string>();
  let duplicatesDropped = 0;

  for (const proposal of proposals) {
    const outcome = validateOneProposal(proposal, deps);
    rejected.push(...outcome.rejections);
    if (!outcome.accepted) continue;
    const snapshotKey = [...outcome.accepted.memberEvidenceIds].sort().join("|");
    if (seenMemberSnapshots.has(snapshotKey)) {
      // 同成员快照（含换事件类型/换目标）只记一组。
      duplicatesDropped += 1;
      continue;
    }
    seenMemberSnapshots.add(snapshotKey);
    accepted.push(outcome.accepted);
  }

  return { accepted, rejected, duplicatesDropped };
}
