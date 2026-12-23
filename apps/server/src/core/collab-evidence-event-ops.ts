import crypto from "node:crypto";
import { CheesesError } from "@cheeses/shared";
import {
  type EvidenceEventReverifyRow,
  getMemberFacts,
  listLivePriorPairEvents,
  reverifyEventRowsInTx,
} from "./collab-evidence-event-reverify.js";
import { evaluateEvidenceEventCandidate } from "./collab-evidence-event-state.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";
import type { SqlitePassageEngine } from "./sqlite-passage-ops.js";

/**
 * v3.7 W4 F3 事件候选写入层（UI-R24-03 / ADR-120；纯状态机真身见
 * `collab-evidence-event-state.ts`，失效降级引擎见 `collab-evidence-event-invalidate.ts`，
 * 行级复验真身见 `collab-evidence-event-reverify.ts`）：
 * - **落库**：候选组完成（共享 Schema、成员哈希、指纹、水位四条件齐备，W3 闸门）时，
 *   组事务内写入模型建议的事件候选：source/target 解析为本组成员的 evidence_id 与
 *   source_sequence；同一来源+类型+目标只记一次且**库级跨组生效**（UI-R24-02 /
 *   AC-R24-03「各句只列一次」）——同库任一组既有存活事件即重复，重复候选落 rejected 行
 *   `EVIDENCE_EVENT_DUPLICATE:<id>` 可追溯，存活事件只记一次；
 * - 目标可具体到先前一对：库级恰有一条 structurally_valid 前序事件以新事件目标为源
 *   且在本组时自动接 `depends_on_event_id`；库级 ≥2 条即归属不唯一——新事件落
 *   needs_review（TARGET_AMBIGUOUS）且不绑定（争议/失效事件不作依据，UI-R24-02
 *   「归属不唯一留待核对」，禁止以序号/文本/先后盲选某一对）；
 *   前序依赖只指向事务内已写入的事件，天然无环；
 * - **晚到第二对即时降级**（v3.7 B fix，#177）：新存活前序对落库时立即以其 source
 *   为目标重核库内非终态事件——原「唯一绑定」不再唯一即刻退回待核，不依赖下一次
 *   无关失效触发（行级复验真身见 `collab-evidence-event-reverify.ts`）。
 * - 模型 topic/rationale 不落库，事件 rationale 恒空串；「批内正文日期分先后」由
 *   注入的 passages 日期解析器提供（缺省日期未知 → 初始批内更正一律待核对，绝不猜测）；
 * - 成员/组伪造在事务内直接抛错（与 W3 同口径：任一失败整体回滚，绝不留半组）；
 *   本层不读全局活动库，绑定目标库 ID（ADR-119）。
 */

/** 事件日期解析：给定文档行范围的正文明确日期；未知或歧义返回 null（绝不猜测先后）。 */
export type EvidenceEventDateResolver = (
  documentId: string,
  startLine: number,
  endLine: number,
) => string | null;

/** 一条待写入的事件候选（组事务内；target 仅 observed 允许为 null）。 */
export interface EvidenceEventCandidateSeed {
  readonly groupId: string;
  readonly eventType: string;
  readonly sourceEvidenceId: string;
  readonly targetEvidenceId: string | null;
}

export interface EvidenceEventInsertSummary {
  readonly insertedCount: number;
  readonly rejectedCount: number;
}

/**
 * 以 passages 投影装配事件日期解析（组合根专用；引擎缺省返回 undefined = 日期未知，
 * 初始批内更正一律「先后不明」待核对）。一段范围命中多个不同正文日期按歧义处理
 * 返回 null（AC-R24-04：同日不明不得用于更正）。
 */
export function createPassageEventDateResolver(
  passages?: SqlitePassageEngine,
): EvidenceEventDateResolver | undefined {
  if (!passages) return undefined;
  return (documentId, startLine, endLine) => {
    const dates = new Set<string>();
    for (const row of passages.listByDocumentRange(documentId, startLine, endLine)) {
      if (row.event_date != null && row.event_date !== "") dates.add(row.event_date);
    }
    return dates.size === 1 ? (dates.values().next().value as string) : null;
  };
}

/**
 * 库级重复判定（UI-R24-02 / AC-R24-03「同一来源、类型、目标只记一次」，跨组生效）：
 * 同库同（来源,类型,目标）三元组的既有存活事件（任一组）即重复；rejected/stale 不阻断
 * （终态历史不得冒充存活依据），终态原件的同对可正常重提并重新核验。
 * 有意取舍（第二轮复核确认可接受，保守方向）：判定只看存活行、不回溯终态行所属组的
 * 现状——跨过已 stale 的组重提同对允许落存活新行；真实流程中成员死亡即快照改变走新建组，
 * 实际不可达，保留宽松语义以不误伤终态历史。本事务内已写入的行同样可见（同连接同事务）。
 */
function findLiveDuplicateEventId(
  collab: CollabSqliteEngine,
  libraryId: string,
  sourceEvidenceId: string,
  eventType: string,
  targetEvidenceId: string | null,
): string | null {
  const row =
    targetEvidenceId == null
      ? (collab.db
          .prepare(
            `SELECT event_id FROM evidence_events
       WHERE library_id = ? AND source_evidence_id = ? AND event_type = ?
         AND target_evidence_id IS NULL
         AND status IN ('proposed', 'structurally_valid', 'needs_review')
       ORDER BY rowid LIMIT 1`,
          )
          .get(libraryId, sourceEvidenceId, eventType) as { event_id: string } | undefined)
      : (collab.db
          .prepare(
            `SELECT event_id FROM evidence_events
       WHERE library_id = ? AND source_evidence_id = ? AND event_type = ?
         AND target_evidence_id = ?
         AND status IN ('proposed', 'structurally_valid', 'needs_review')
       ORDER BY rowid LIMIT 1`,
          )
          .get(libraryId, sourceEvidenceId, eventType, targetEvidenceId) as
          | { event_id: string }
          | undefined);
  return row?.event_id ?? null;
}

function assertGroupExists(collab: CollabSqliteEngine, libraryId: string, groupId: string): void {
  const row = collab.db
    .prepare("SELECT 1 AS ok FROM evidence_groups WHERE library_id = ? AND group_id = ?")
    .get(libraryId, groupId);
  if (!row) {
    throw new CheesesError(422, "EVIDENCE_EVENT_GROUP_MISSING", `候选组不存在：${groupId}`);
  }
}

function assertMember(
  collab: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
  evidenceId: string,
): void {
  const row = collab.db
    .prepare(
      "SELECT 1 AS ok FROM evidence_group_members WHERE library_id = ? AND group_id = ? AND evidence_id = ?",
    )
    .get(libraryId, groupId, evidenceId);
  if (!row) {
    throw new CheesesError(
      422,
      "EVIDENCE_EVENT_MEMBER_FORGED",
      `事件端点不是本组成员（事务回滚）：${evidenceId}`,
    );
  }
}

const INSERT_EVENT_SQL = `
INSERT INTO evidence_events (
  event_id, library_id, group_id, event_type, status, status_reason,
  source_evidence_id, source_sequence, target_evidence_id, target_sequence,
  depends_on_event_id, rationale, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`;

/**
 * 组事务内写入事件候选（调用方须已处于 collab.sqlite 事务中；任一端点伪造即抛错回滚）。
 * 与既有存活事件及本批已写候选按（来源,类型,目标）三元组去重：重复候选落 rejected 行
 * 可追溯，存活事件只记一次。depends_on 仅解析到组内唯一以目标为源的 structurally_valid
 * 前序事件（争议与失效事件不作依据）。
 */
export function insertGroupEventCandidatesInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  candidates: readonly EvidenceEventCandidateSeed[],
  now: string,
  deps: { readonly resolveEventDate?: EvidenceEventDateResolver } = {},
): EvidenceEventInsertSummary {
  let insertedCount = 0;
  let rejectedCount = 0;
  for (const candidate of candidates) {
    assertGroupExists(collab, libraryId, candidate.groupId);
    assertMember(collab, libraryId, candidate.groupId, candidate.sourceEvidenceId);
    const hasTarget = candidate.eventType !== "observed";
    const targetId = hasTarget ? candidate.targetEvidenceId : null;
    if (hasTarget && targetId == null) {
      throw new CheesesError(
        422,
        "EVIDENCE_EVENT_TARGET_REQUIRED",
        "非 observed 事件候选缺少目标成员（事务回滚）。",
      );
    }
    if (targetId != null) assertMember(collab, libraryId, candidate.groupId, targetId);
    const sourceFacts = getMemberFacts(
      collab,
      libraryId,
      candidate.sourceEvidenceId,
      deps.resolveEventDate,
    );
    if (!sourceFacts) {
      throw new CheesesError(
        422,
        "EVIDENCE_EVENT_MEMBER_FORGED",
        `事件源未登记为真实证据片段（事务回滚）：${candidate.sourceEvidenceId}`,
      );
    }
    const targetFacts = targetId
      ? getMemberFacts(collab, libraryId, targetId, deps.resolveEventDate)
      : null;
    if (targetId != null && !targetFacts) {
      throw new CheesesError(
        422,
        "EVIDENCE_EVENT_MEMBER_FORGED",
        `事件目标未登记为真实证据片段（事务回滚）：${targetId}`,
      );
    }
    const targetPriorPairs = targetId ? listLivePriorPairEvents(collab, libraryId, targetId) : [];
    const duplicateOfEventId = findLiveDuplicateEventId(
      collab,
      libraryId,
      candidate.sourceEvidenceId,
      candidate.eventType,
      targetId,
    );
    // 「目标可具体到先前一对」的可绑定性与归属唯一性同判：depends_on 是同组外键，
    // 跨组唯一前序不可绑定——依赖无法确定，与多目标同口径保守明确待核
    //（UI-R24-02/03；绝不盲选绑定，也绝不把依赖未定的事件当无依赖已定事件落存活）。
    const targetPriorPairBindable =
      targetPriorPairs.length === 1 && targetPriorPairs[0]!.group_id === candidate.groupId;
    const verdict = evaluateEvidenceEventCandidate({
      eventType: candidate.eventType,
      source: sourceFacts,
      target: targetFacts,
      duplicateOfEventId,
      targetPriorPairCount: targetPriorPairs.length,
      targetPriorPairBindable,
    });
    let dependsOnEventId: string | null = null;
    if (targetId != null && verdict.status !== "rejected" && targetPriorPairs.length === 1) {
      // 唯一前序可绑定（恰一条且在本组）才接 depends_on；不可绑定/归属不唯一绝不绑定。
      const prior = targetPriorPairs[0]!;
      if (targetPriorPairBindable) dependsOnEventId = prior.event_id;
    }
    const eventId = `ee_${crypto.randomUUID()}`;
    collab.db
      .prepare(INSERT_EVENT_SQL)
      .run(
        eventId,
        libraryId,
        candidate.groupId,
        candidate.eventType,
        verdict.status,
        verdict.statusReason,
        candidate.sourceEvidenceId,
        sourceFacts.sourceSequence,
        targetId,
        targetFacts?.sourceSequence ?? null,
        dependsOnEventId,
        now,
      );
    if (verdict.status === "rejected") rejectedCount += 1;
    else insertedCount += 1;
    if (verdict.status === "structurally_valid" && targetId != null) {
      // v3.7 B fix（#177 晚到第二对即时降级）：新存活前序对（source→target）落库即重核
      // 全库以其 source 为目标成员的非终态事件——第二对到达使原「唯一绑定」不再唯一，
      // 不等下一次无关失效才暴露。与失效引擎共用同一行级复验真身（同组/跨组、目标
      // 先后次序一律按当前事实重算；只降不升护栏防后续撤销反向提升）。
      const targetingRows = collab.db
        .prepare(
          `SELECT event_id, group_id, event_type, status, status_reason,
                  source_evidence_id, target_evidence_id, depends_on_event_id
           FROM evidence_events
           WHERE library_id = ? AND status NOT IN ('stale', 'rejected')
             AND target_evidence_id = ?`,
        )
        .all(libraryId, candidate.sourceEvidenceId) as EvidenceEventReverifyRow[];
      reverifyEventRowsInTx(collab, libraryId, targetingRows, new Set(), deps.resolveEventDate, []);
    }
  }
  return { insertedCount, rejectedCount };
}
