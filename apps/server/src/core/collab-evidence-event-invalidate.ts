import type { EvidenceEventDateResolver } from "./collab-evidence-event-ops.js";
import {
  type EvidenceEventReverifyRow,
  reverifyEventRowsInTx,
} from "./collab-evidence-event-reverify.js";
import {
  type EventDependencyEdge,
  planEventInvalidationClosure,
} from "./collab-evidence-event-state.js";
import { isExcludedMaskedPath } from "./collab-evidence-ops.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W4 F3 失效降级引擎（UI-R24-03 / AC-R24-03 / ADR-120；全部判定由程序完成，
 * 不调用模型；须在 collab.sqlite 事务内调用，与源变化写入原子提交）：
 * - **触发**：源变化——新观察/哈希变化（采集层）、可见性撤销、主动排除（清理层）、
 *   来源删除（命令层 sources.yaml 移除路径，AC-R24-05「来源删除停止回引」）；
 * - **精确到对**：只有源或目标引用该文档记录的非终态事件转 stale，级联按
 *   `depends_on_event_id` 的逆向边传递——A 失效只撤其相关事件；C 失效撤 C 参与的
 *   事件及依赖 C→X 的下游事件（闭包见状态机 `planEventInvalidationClosure`）；
 * - **独立部分保留并重验**：未受影响的存活事件按当前事实（观察序号、初始批、正文
 *   日期）重跑状态机，状态变化才改写并留 `EVIDENCE_EVENT_REVALIDATED:<原因>`；
 *   rejected / stale 为终态，重验与失效均不改写（复验不倒推，AC-R24-03）；
 * - **组降级**：组内「存活成员」（非排除脱敏、仍为所在文档最新观察、且非本次变化文档）
 *   不足两成员时整组降级——排除触发按 W2 口径清空主题/目标/理由/指纹并标 invalid
 *  （原文已清除不可复原），其余触发仅置 stale 并留机器原因（主题与指纹保留可追溯）。
 */

/**
 * 源变化触发原因（机器原因后缀；新观察/哈希变化在采集层接线，排除在清理层接线，
 * 来源删除在命令层 sources.yaml 移除路径接线——AC-R24-05「来源删除停止回引」）。
 */
export type EvidenceSourceChangeTrigger =
  | "new_observation"
  | "visibility_revoked"
  | "excluded"
  | "source_deleted";

export interface EvidenceInvalidationResult {
  readonly staledEventIds: readonly string[];
  readonly revalidatedEventIds: readonly string[];
  readonly downgradedGroupIds: readonly string[];
}

/** 受影响组定位：本库中含该文档任一片段记录的候选组（子查询定位，不拼 IN 参数）。 */
const AFFECTED_GROUPS_SUBQUERY = `SELECT group_id FROM evidence_group_members WHERE library_id = ?
  AND evidence_id IN (SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?)`;

interface NonTerminalEventRow {
  readonly event_id: string;
  readonly group_id: string;
  readonly event_type: string;
  readonly status: string;
  readonly status_reason: string;
  readonly source_evidence_id: string;
  readonly target_evidence_id: string | null;
  readonly depends_on_event_id: string | null;
}

const NON_TERMINAL_EVENT_COLUMNS = `event_id, group_id, event_type, status, status_reason,
       source_evidence_id, target_evidence_id, depends_on_event_id`;

/**
 * 源变化失效降级（调用方须已处于 collab.sqlite 事务中）：受影响事件转 stale 并级联
 * 依赖下游；独立部分按状态机以当前事实重验；组存活成员不足两成员整组降级。
 * 幂等：终态行（stale / rejected）不重写，重复触发零变化。
 */
export function invalidateEventsForChangedDocumentInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  trigger: EvidenceSourceChangeTrigger,
  now: string,
  deps: { readonly resolveEventDate?: EvidenceEventDateResolver } = {},
): EvidenceInvalidationResult {
  const downgradedGroupIds: string[] = [];
  const staledEventIds: string[] = [];
  const revalidatedEventIds: string[] = [];
  const affectedGroupIds = (
    collab.db
      .prepare(
        `SELECT DISTINCT m.group_id AS group_id FROM evidence_group_members m
         JOIN evidence_records r ON r.library_id = m.library_id AND r.evidence_id = m.evidence_id
         WHERE m.library_id = ? AND r.document_id = ?`,
      )
      .all(libraryId, documentId) as Array<{ group_id: string }>
  ).map((row) => row.group_id);
  if (affectedGroupIds.length === 0) {
    return { staledEventIds, revalidatedEventIds, downgradedGroupIds };
  }
  const rows = collab.db
    .prepare(
      `SELECT ${NON_TERMINAL_EVENT_COLUMNS}
       FROM evidence_events
       WHERE library_id = ? AND status NOT IN ('stale', 'rejected')
         AND group_id IN (${AFFECTED_GROUPS_SUBQUERY})`,
    )
    .all(libraryId, libraryId, libraryId, documentId) as NonTerminalEventRow[];
  const docRecordIds = new Set(
    (
      collab.db
        .prepare(
          "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?",
        )
        .all(libraryId, documentId) as Array<{ evidence_id: string }>
    ).map((row) => row.evidence_id),
  );
  const directlyAffected = new Set(
    rows
      .filter(
        (row) =>
          docRecordIds.has(row.source_evidence_id) ||
          (row.target_evidence_id != null && docRecordIds.has(row.target_evidence_id)),
      )
      .map((row) => row.event_id),
  );
  const edges: EventDependencyEdge[] = rows.map((row) => ({
    eventId: row.event_id,
    dependsOnEventId: row.depends_on_event_id,
  }));
  const affected = planEventInvalidationClosure(edges, directlyAffected);
  const dependsOnByEventId = new Map(rows.map((row) => [row.event_id, row.depends_on_event_id]));
  const staleStmt = collab.db.prepare(
    "UPDATE evidence_events SET status = 'stale', status_reason = ?, rationale = '' WHERE library_id = ? AND event_id = ? AND status NOT IN ('stale', 'rejected')",
  );
  for (const eventId of affected) {
    const reason = directlyAffected.has(eventId)
      ? `EVIDENCE_EVENT_SOURCE_CHANGED:${trigger}:${documentId}`
      : `EVIDENCE_EVENT_DEPENDENCY_STALE:${dependsOnByEventId.get(eventId) ?? ""}`;
    staleStmt.run(reason, libraryId, eventId);
    staledEventIds.push(eventId);
  }
  reverifySurvivingEvents(
    collab,
    libraryId,
    rows,
    affected,
    deps.resolveEventDate,
    revalidatedEventIds,
  );
  // 归属唯一性级联重验（UI-R24-02「归属不唯一留待核对」的解除侧）：本次失效若使某成员
  // 的存活先前一对归一（TARGET_AMBIGUOUS 待核的依据变化），全库以该成员为目标的非终态
  // 事件按当前事实重验（含跨组；终态不重写）。逐来源参数查询，不拼历史 ID 的 IN 参数。
  const priorSourcesAffected = new Set(
    rows
      .filter((row) => affected.has(row.event_id) && row.target_evidence_id != null)
      .map((row) => row.source_evidence_id),
  );
  for (const sourceEvidenceId of priorSourcesAffected) {
    const targetingRows = collab.db
      .prepare(
        `SELECT ${NON_TERMINAL_EVENT_COLUMNS}
         FROM evidence_events
         WHERE library_id = ? AND status NOT IN ('stale', 'rejected')
           AND target_evidence_id = ?`,
      )
      .all(libraryId, sourceEvidenceId) as NonTerminalEventRow[];
    reverifySurvivingEvents(
      collab,
      libraryId,
      targetingRows,
      affected,
      deps.resolveEventDate,
      revalidatedEventIds,
    );
  }
  downgradeGroupsBelowLiveQuorum(
    collab,
    libraryId,
    affectedGroupIds,
    documentId,
    trigger,
    now,
    downgradedGroupIds,
  );
  return { staledEventIds, revalidatedEventIds, downgradedGroupIds };
}

/**
 * 独立部分重验（行级真身 `reverifyEventRowsInTx` 已收敛到写入层，与「晚到第二对即时
 * 降级」共用同一口径，防两处判定漂移）：按当前事实重跑状态机，状态变化才改写并留
 * 机器原因；依赖未定家族只降不升（UI-R24-02/03）。
 */
function reverifySurvivingEvents(
  collab: CollabSqliteEngine,
  libraryId: string,
  rows: readonly EvidenceEventReverifyRow[],
  affected: ReadonlySet<string>,
  resolveEventDate: EvidenceEventDateResolver | undefined,
  revalidatedEventIds: string[],
): void {
  reverifyEventRowsInTx(collab, libraryId, rows, affected, resolveEventDate, revalidatedEventIds);
}

/** 组降级：存活成员（非排除、仍为所在文档最新观察、非本次变化文档）不足两成员整组降级。 */
function downgradeGroupsBelowLiveQuorum(
  collab: CollabSqliteEngine,
  libraryId: string,
  affectedGroupIds: readonly string[],
  documentId: string,
  trigger: EvidenceSourceChangeTrigger,
  now: string,
  downgradedGroupIds: string[],
): void {
  const latestSeqByDoc = new Map<string, number>(
    (
      collab.db
        .prepare(
          "SELECT document_id, MAX(source_sequence) AS max_seq FROM source_versions WHERE library_id = ? GROUP BY document_id",
        )
        .all(libraryId) as Array<{ document_id: string; max_seq: number }>
    ).map((row) => [row.document_id, Number(row.max_seq)]),
  );
  for (const groupId of affectedGroupIds) {
    const members = collab.db
      .prepare(
        `SELECT r.document_id AS document_id, r.source_sequence AS source_sequence,
                v.relative_path AS relative_path
         FROM evidence_group_members m
         JOIN evidence_records r ON r.library_id = m.library_id AND r.evidence_id = m.evidence_id
         JOIN source_versions v ON v.library_id = r.library_id AND v.document_id = r.document_id
          AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
         WHERE m.library_id = ? AND m.group_id = ?`,
      )
      .all(libraryId, groupId) as Array<{
      document_id: string;
      source_sequence: number;
      relative_path: string;
    }>;
    const liveCount = members.filter(
      (member) =>
        member.document_id !== documentId &&
        !isExcludedMaskedPath(member.relative_path) &&
        latestSeqByDoc.get(member.document_id) === Number(member.source_sequence),
    ).length;
    if (liveCount >= 2) continue;
    downgradeGroupInTx(collab, libraryId, groupId, trigger, documentId, now);
    downgradedGroupIds.push(groupId);
  }
}

/** 整组降级：排除触发按 W2 清理口径清空；其余触发仅置 stale 并留机器原因。 */
function downgradeGroupInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
  trigger: EvidenceSourceChangeTrigger,
  documentId: string,
  now: string,
): void {
  if (trigger === "excluded") {
    collab.db
      .prepare(
        `UPDATE evidence_groups SET topic = '', target_ref = '', rationale = '',
           status = 'stale', status_reason = ?, analysis_status = 'invalid', analysis_reason = ?,
           model_id = '', prompt_ver = '', input_set_hash = '', output_ver = '', updated_at = ?
         WHERE library_id = ? AND group_id = ?`,
      )
      .run(
        `文档 ${documentId} 已被主动排除，证据内容与衍生原文已按关联清除`,
        `文档 ${documentId} 已被主动排除，片段原文与衍生原文已清除`,
        now,
        libraryId,
        groupId,
      );
    return;
  }
  collab.db
    .prepare(
      `UPDATE evidence_groups SET status = 'stale', status_reason = ?, updated_at = ?
       WHERE library_id = ? AND group_id = ? AND status <> 'stale'`,
    )
    .run(`EVIDENCE_GROUP_SOURCE_CHANGED:${trigger}:${documentId}`, now, libraryId, groupId);
}
