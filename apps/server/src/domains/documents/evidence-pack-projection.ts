import type { KnowledgePack } from "@cheeses/shared";
import type { EvidenceEventReadRow } from "../../core/collab-evidence-read-ops.js";

/**
 * v3.7 W5 知识包纯投影函数（自 evidence-knowledge-pack 拆出守文件行数红线）：
 * 重复组身份键、状态原因脱敏、可见事件门、已过滤组的可见重算主题与状态。
 * 全部为纯函数（零 IO、零存储访问），语义与契约见 evidence-knowledge-pack.ts 头注释
 * （UI-R22-03「重算组名、理由、状态、计数」/ AC-R9-16 / AC-R22-04 / ADR-120）。
 */

/** 自动整理作业在 ai_runs 的幂等键前缀（与 evidence-job-execute 登记口径一致）。 */
const EVIDENCE_ORGANIZE_RUN_PREFIX = "evidence-organize-";

/**
 * UI-R9-01「整理失败」判定（纯函数）：在按开始时间倒序的 ai_runs 中，取覆盖当前文档的
 * 最近一次自动整理作业，以 `failed` 收场（含启动中断标记）即为失败；后续成功或无记录
 * 均不算失败。只读既有运行记录，零模型调用、零新增存储。
 */
export function latestOrganizeRunFailed(
  runsNewestFirst: ReadonlyArray<{
    readonly idempotency_key: string;
    readonly status: string;
    readonly scope_doc_ids: readonly string[];
  }>,
  documentId: string,
): boolean {
  const latest = runsNewestFirst.find(
    (run) =>
      run.idempotency_key.startsWith(EVIDENCE_ORGANIZE_RUN_PREFIX) &&
      run.scope_doc_ids.includes(documentId),
  );
  return latest?.status === "failed";
}

/** 可见成员身份键（重复组判定与跨组一致性口径；输入为已序列化的包成员行）。 */
export function memberIdentityKey(member: {
  readonly document_id: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly range_hash: string;
}): string {
  return `${member.document_id}#${member.start_line}-${member.end_line}#${member.range_hash}`;
}

/** 状态原因脱敏：引用不可见文档/事件 ID 的机器后缀剥离（编号与状态不外泄）。 */
function scrubReason(
  reason: string,
  visibleDocIds: ReadonlySet<string>,
  visibleEventIds: ReadonlySet<string>,
): string {
  const docScoped =
    /^(EVIDENCE_GROUP_SOURCE_CHANGED|EVIDENCE_EVENT_SOURCE_CHANGED):([^:]+):(.+)$/.exec(reason);
  if (docScoped) {
    const trigger = docScoped[1] ?? "";
    const cause = docScoped[2] ?? "";
    const docId = docScoped[3] ?? "";
    return visibleDocIds.has(docId) ? reason : `${trigger}:${cause}`;
  }
  const depStale = /^(EVIDENCE_EVENT_DEPENDENCY_STALE):(.+)$/.exec(reason);
  if (depStale) {
    const depEventId = depStale[2] ?? "";
    return visibleEventIds.has(depEventId)
      ? reason
      : (depStale[1] ?? "EVIDENCE_EVENT_DEPENDENCY_STALE");
  }
  return reason;
}

/**
 * 事件「源/目标均为可见成员且序号一致」过滤；无 rejected 行（内部可追溯不外发）。
 * 可选项目门：成员显式项目与当前文档不同的事件不外发（跨项目事件不进当前对象包）。
 */
export function visibleEventsFor(
  events: readonly EvidenceEventReadRow[],
  members: ReadonlyMap<string, number>,
  projectGate?: {
    readonly projectByMember: ReadonlyMap<string, string | null>;
    readonly currentProject: string | null;
  },
): EvidenceEventReadRow[] {
  const kept = events.filter((event) => {
    if (event.status === "rejected") return false;
    if (members.get(event.source_evidence_id) !== event.source_sequence) return false;
    if (
      event.target_evidence_id != null &&
      members.get(event.target_evidence_id) !== event.target_sequence
    ) {
      return false;
    }
    if (projectGate) {
      for (const memberId of [event.source_evidence_id, event.target_evidence_id]) {
        if (memberId == null) continue;
        const project = projectGate.projectByMember.get(memberId);
        if (project != null && project !== "" && project !== projectGate.currentProject) {
          return false;
        }
      }
    }
    return true;
  });
  // 前序依赖被剔除时连带剔除（知识包一致性：依赖必须同组且无悬空）。
  const keptIds = new Set(kept.map((event) => event.event_id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const event of kept) {
      if (
        keptIds.has(event.event_id) &&
        event.depends_on_event_id != null &&
        !keptIds.has(event.depends_on_event_id)
      ) {
        keptIds.delete(event.event_id);
        changed = true;
      }
    }
  }
  return kept.filter((event) => keptIds.has(event.event_id));
}

/**
 * 已过滤组的可见重算主题：可见成员摘录的 ≥4 字公共连续子串（共同且可核的原文短语，
 * 与界面对照区组提示同口径），无公共短语时退回首个可见成员的可读文名。只由当前读者
 * 可见内容组成，绝不回传含隐藏材料衍生描述的存储主题（存量自由文本覆盖，UI-R22-03）。
 */
/** 公共短语首尾标点清理（与前端 comparison-topic 同口径）。 */
const EDGE_PUNCTUATION_RE = /^[，。、；：！？,.;:!?]+|[，。、；：！？,.;:!?]+$/g;

function visibleGroupTopic(members: KnowledgePack["groups"][number]["members"]): string {
  const normalize = (text: string) => text.replace(/\s+/g, "");
  const first = normalize(members[0]?.excerpt ?? "");
  if (first.length >= 4) {
    for (let size = Math.min(first.length, 24); size >= 4; size -= 1) {
      for (let start = 0; start + size <= first.length; start += 1) {
        const candidate = first.slice(start, start + size);
        if (members.every((member) => normalize(member.excerpt).includes(candidate))) {
          const trimmed = candidate.replace(EDGE_PUNCTUATION_RE, "");
          if (trimmed.length >= 4) return trimmed;
        }
      }
    }
  }
  const path = members[0]?.relative_path ?? "";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.endsWith(".md") ? base.slice(0, -3) : base;
}

/**
 * 已过滤组的可见重算状态（v3.7 W5 验收「只返回当前读者可见的有效证据、状态与缺口」）：
 * 任一可见事件已失效 → stale；否则任一可见事件待核对 → needs_review；否则 valid。
 * 隐藏成员引起的存储状态迁移（只改 H 使组 needs_review→stale）绝不带出（AC-R22-04）。
 */
function recomputedGroupStatus(
  events: readonly EvidenceEventReadRow[],
): "valid" | "needs_review" | "stale" {
  let needsReview = false;
  for (const event of events) {
    if (event.status === "stale") return "stale";
    if (event.status === "needs_review") needsReview = true;
  }
  return needsReview ? "needs_review" : "valid";
}

/** 投影草稿形态（由 evidence-knowledge-pack 收集，本模块统一做锚位残留吸收与两轮装配）。 */
export interface PackGroupDraft {
  readonly row: {
    readonly group_id: string;
    readonly topic: string;
    readonly target_ref: string;
    readonly rationale: string;
    readonly status: string;
    readonly status_reason: string;
    readonly analysis_status: string;
    readonly analysis_reason: string;
  };
  readonly members: KnowledgePack["groups"][number]["members"];
  readonly memberMap: ReadonlyMap<string, number>;
  readonly reduced: boolean;
  readonly hiddenReduced: boolean;
  readonly visibleSourceChanged: boolean;
  readonly events: readonly EvidenceEventReadRow[];
}

/**
 * 锚位残留吸收与两轮装配（纯函数，守 evidence-knowledge-pack 文件与函数行数红线）：
 * - 已过滤组若所有可见成员都已被其他组带出则不再投影（零计数侧信号）；
 * - 组展示状态统一按可见事件推导（UI-R24-03），读者可见成员改写或非隐藏组 stale 时保留 stale。
 */
export function assembleProjectedPack(drafts: readonly PackGroupDraft[]): {
  readonly groups: KnowledgePack["groups"];
  readonly events: KnowledgePack["events"];
} {
  const anchorCountByEvidence = new Map<string, number>();
  for (const draft of drafts) {
    for (const member of draft.members) {
      anchorCountByEvidence.set(
        member.evidence_id,
        (anchorCountByEvidence.get(member.evidence_id) ?? 0) + 1,
      );
    }
  }
  const projected = drafts.filter(
    (draft) =>
      !draft.reduced ||
      !draft.members.every((member) => (anchorCountByEvidence.get(member.evidence_id) ?? 0) >= 2),
  );
  const eventIdsInPack = new Set<string>();
  const memberDocIdsInPack = new Set<string>();
  for (const draft of projected) {
    for (const event of draft.events) eventIdsInPack.add(event.event_id);
    for (const member of draft.members) memberDocIdsInPack.add(member.document_id);
  }
  const groups: KnowledgePack["groups"] = [];
  const events: KnowledgePack["events"] = [];
  for (const draft of projected) {
    const reduced = draft.reduced;
    const projectedStatus: KnowledgePack["groups"][number]["status"] =
      draft.visibleSourceChanged || (!draft.hiddenReduced && draft.row.status === "stale")
        ? "stale"
        : recomputedGroupStatus(draft.events);
    groups.push({
      group_id: draft.row.group_id,
      topic: reduced ? visibleGroupTopic(draft.members) : draft.row.topic,
      target_ref: reduced || !draft.memberMap.has(draft.row.target_ref) ? "" : draft.row.target_ref,
      rationale: reduced ? "" : draft.row.rationale,
      status: projectedStatus,
      status_reason: reduced
        ? ""
        : scrubReason(draft.row.status_reason, memberDocIdsInPack, eventIdsInPack),
      analysis_status: draft.row
        .analysis_status as KnowledgePack["groups"][number]["analysis_status"],
      analysis_reason: draft.row.analysis_reason,
      members: draft.members,
    });
    for (const event of draft.events) {
      events.push({
        event_id: event.event_id,
        group_id: draft.row.group_id,
        event_type: event.event_type as KnowledgePack["events"][number]["event_type"],
        status: event.status as KnowledgePack["events"][number]["status"],
        status_reason: reduced
          ? ""
          : scrubReason(event.status_reason, memberDocIdsInPack, eventIdsInPack),
        source_evidence_id: event.source_evidence_id,
        source_sequence: event.source_sequence,
        target_evidence_id: event.target_evidence_id ?? null,
        target_sequence: event.target_sequence ?? null,
        depends_on_event_id: event.depends_on_event_id ?? null,
        rationale: reduced ? "" : event.rationale,
      });
    }
  }
  return { groups, events };
}
