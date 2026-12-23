import type { EvidenceEventDateResolver } from "./collab-evidence-event-ops.js";
import {
  type EvidenceEventMemberFacts,
  evaluateEvidenceEventCandidate,
} from "./collab-evidence-event-state.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W5 事件行级复验真身（fix3b B 拆分落位；写入侧「晚到第二对即时降级」与失效
 * 引擎的独立部分重验共用同一实现，防两处口径漂移）：按当前事实重跑状态机，状态变化
 * 才改写并留机器原因。保守边界（UI-R24-02/03）：
 * - 原绑定不再唯一（第二对晚到）或唯一存活前序已不是原绑定 → 重查退回待核；
 * - 依赖未定家族（TARGET_AMBIGUOUS / TARGET_UNBINDABLE，含 REVALIDATED 形态）绝不
 *   自动提升为 structurally_valid——旧对消失只减少可选依据，不产生新的确定性。
 * 对 event-ops 仅类型级反向引用（编译期擦除，无运行时循环依赖）。
 */

interface MemberFactRow {
  readonly document_id: string;
  readonly source_sequence: number;
  readonly start_line: number;
  readonly end_line: number;
  readonly initial_batch: number;
  readonly batch_id: string;
}

/** 成员事实装配：记录行 + 观察行（初始批标识与批次 ID）+ 正文日期（解析器可选）。 */
export function getMemberFacts(
  collab: CollabSqliteEngine,
  libraryId: string,
  evidenceId: string,
  resolveDate?: EvidenceEventDateResolver,
): EvidenceEventMemberFacts | null {
  const row = collab.db
    .prepare(
      `SELECT r.document_id, r.source_sequence, r.start_line, r.end_line, v.initial_batch, v.batch_id
       FROM evidence_records r
       JOIN source_versions v
         ON v.library_id = r.library_id AND v.document_id = r.document_id
        AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
       WHERE r.library_id = ? AND r.evidence_id = ?`,
    )
    .get(libraryId, evidenceId) as MemberFactRow | undefined;
  if (!row) return null;
  const eventDate = resolveDate ? resolveDate(row.document_id, row.start_line, row.end_line) : null;
  return {
    evidenceId,
    sourceSequence: Number(row.source_sequence),
    initialBatch: Number(row.initial_batch) === 1,
    batchId: row.batch_id ?? null,
    eventDate: eventDate ?? null,
  };
}

interface LivePriorPairRow {
  readonly event_id: string;
  readonly group_id: string;
}

/**
 * 目标成员在库内的存活「先前一对」列表（以该目标为源、带成对目标的 structurally_valid
 * 事件，库级跨组计数；争议/失效事件不作依据，AC-R24-03）。同连接同事务可见本批已写行。
 * 恰一条且在本组 → 自动接 depends_on（同组外键）；≥2 条 → 归属不唯一，新事件待核不绑定
 * （UI-R24-02「归属不唯一留待核对」；禁止以序号/文本/先后盲选某一对）。
 */
export function listLivePriorPairEvents(
  collab: CollabSqliteEngine,
  libraryId: string,
  targetEvidenceId: string,
): LivePriorPairRow[] {
  return collab.db
    .prepare(
      `SELECT event_id, group_id FROM evidence_events
       WHERE library_id = ? AND source_evidence_id = ? AND target_evidence_id IS NOT NULL
         AND status = 'structurally_valid'
       ORDER BY rowid`,
    )
    .all(libraryId, targetEvidenceId) as LivePriorPairRow[];
}

/** 归属未定家族（不自动提升的待核原因；含 REVALIDATED 前缀形态）。 */
function isTargetUndeterminedReason(statusReason: string): boolean {
  const reason = statusReason.startsWith("EVIDENCE_EVENT_REVALIDATED:")
    ? statusReason.slice("EVIDENCE_EVENT_REVALIDATED:".length)
    : statusReason;
  return (
    reason.startsWith("EVIDENCE_EVENT_TARGET_AMBIGUOUS") ||
    reason.startsWith("EVIDENCE_EVENT_TARGET_UNBINDABLE")
  );
}

/** 重验输入行：与失效引擎共享的最小列集（写入侧即时重核与失效侧复验同口径）。 */
export interface EvidenceEventReverifyRow {
  readonly event_id: string;
  readonly group_id: string;
  readonly event_type: string;
  readonly status: string;
  readonly status_reason: string;
  readonly source_evidence_id: string;
  readonly target_evidence_id: string | null;
  readonly depends_on_event_id: string | null;
}

/**
 * 行级复验（写入侧与失效侧共享同一真身，防止两处口径漂移）：按当前事实重跑状态机
 * （含归属唯一性与可绑定性的当前口径），状态变化才改写并留机器原因。保守边界
 * （UI-R24-02/03）：
 * - 原绑定不再唯一（第二对晚到）或唯一存活前序已不是原绑定 → 重查退回待核；
 * - 依赖未定家族（TARGET_AMBIGUOUS / TARGET_UNBINDABLE，含 REVALIDATED 形态）绝不
 *   自动提升为 structurally_valid——旧对消失只减少可选依据，不产生新的确定性。
 */
export function reverifyEventRowsInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  rows: readonly EvidenceEventReverifyRow[],
  skipEventIds: ReadonlySet<string>,
  resolveEventDate: EvidenceEventDateResolver | undefined,
  revalidatedEventIds: string[],
): void {
  for (const row of rows) {
    if (skipEventIds.has(row.event_id)) continue;
    const sourceFacts = getMemberFacts(collab, libraryId, row.source_evidence_id, resolveEventDate);
    if (!sourceFacts) continue;
    const targetFacts =
      row.target_evidence_id != null
        ? getMemberFacts(collab, libraryId, row.target_evidence_id, resolveEventDate)
        : null;
    if (row.target_evidence_id != null && !targetFacts) continue;
    // 归属唯一性与可绑定性别按当前存活前序对重算：恰一条且（无绑定，或绑定的就是这条）
    // 才沿用既有可追溯结论；绑定的原对已被别的存活对取代 → 依赖无法确定，退回待核，
    // 绝不盲选新绑定。诞生即依赖未定的事件由下方「只降不升」护栏兜住，不随旧对消失提升。
    const targetPriorPairs =
      row.target_evidence_id != null
        ? listLivePriorPairEvents(collab, libraryId, row.target_evidence_id)
        : [];
    const targetPriorPairBindable =
      targetPriorPairs.length !== 1 ||
      row.depends_on_event_id == null ||
      targetPriorPairs[0]!.event_id === row.depends_on_event_id;
    const verdict = evaluateEvidenceEventCandidate({
      eventType: row.event_type,
      source: sourceFacts,
      target: targetFacts,
      duplicateOfEventId: null,
      targetPriorPairCount: targetPriorPairs.length,
      targetPriorPairBindable,
    });
    // 依赖未定家族只降不升：旧对消失不得把之前未确定的依赖自动提升为已定。
    if (
      verdict.status === "structurally_valid" &&
      row.status === "needs_review" &&
      isTargetUndeterminedReason(row.status_reason)
    ) {
      continue;
    }
    if (verdict.status === row.status) continue;
    collab.db
      .prepare(
        "UPDATE evidence_events SET status = ?, status_reason = ? WHERE library_id = ? AND event_id = ?",
      )
      .run(
        verdict.status,
        `EVIDENCE_EVENT_REVALIDATED:${verdict.statusReason}`,
        libraryId,
        row.event_id,
      );
    revalidatedEventIds.push(row.event_id);
  }
}
