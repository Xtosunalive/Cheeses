import crypto from "node:crypto";
import { CheesesError } from "@cheeses/shared";
import {
  type EvidenceEventCandidateSeed,
  type EvidenceEventDateResolver,
  insertGroupEventCandidatesInTx,
} from "./collab-evidence-event-ops.js";
import type {
  EvidenceGroupCompletion,
  EvidenceGroupEventUpdate,
  EvidenceRecordRow,
} from "./collab-evidence-group-ops.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W3/W4 候选证据组事务真身（ADR-120 完成四条件 / UI-R9-02；类型契约见
 * `collab-evidence-group-ops.ts`，事件候选核验见 `collab-evidence-event-ops.ts`）：
 * - 组、成员、事件候选与完成水位在 collab.sqlite **同一事务**内提交，任一失败整体
 *   回滚，绝不留半组（成员复合外键已强制同库与真实编号，事务层再防御性复检）；
 * - 完成水位按 `(library_id, input_set_hash, output_ver)` 独立记录；事务内先查水位
 *  （并发同集合同版本已完成 → 幂等跳过）；
 * - 成员伪造与缺哈希/版本在事务内抛错，调用方整体回滚。
 */

/** 句柄守卫：与观察写入层同口径，旧运行态关闭后的晚到写入一律拒绝（ADR-119）。 */
export function assertGroupStoreOpen(collab: CollabSqliteEngine): void {
  if (!collab.db.open) {
    throw new CheesesError(
      409,
      "EVIDENCE_RUNTIME_CLOSED",
      "历史记录运行态已关闭，候选组晚到写入已拒绝。",
      { remediation: "该候选将在下次有效分析中按完成水位规则重判。" },
    );
  }
}

interface GroupRecordRow extends EvidenceRecordRow {}

export function getEvidenceRecord(
  collab: CollabSqliteEngine,
  libraryId: string,
  evidenceId: string,
): GroupRecordRow | null {
  return (
    (collab.db
      .prepare(
        `SELECT r.evidence_id, r.document_id, r.source_sequence, r.content_hash,
                r.start_line, r.end_line, r.range_hash, v.relative_path
         FROM evidence_records r
         JOIN source_versions v
           ON v.library_id = r.library_id AND v.document_id = r.document_id
          AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
         WHERE r.library_id = ? AND r.evidence_id = ?`,
      )
      .get(libraryId, evidenceId) as GroupRecordRow | undefined) ?? null
  );
}

/** 每文档最新观察的片段行：相关子查询定位最新序号，无 IN 参数拼接。 */
const LATEST_RECORDS_SQL = `
SELECT r.evidence_id, r.document_id, r.source_sequence, r.content_hash,
       r.start_line, r.end_line, r.range_hash, v.relative_path
FROM evidence_records r
JOIN source_versions v
  ON v.library_id = r.library_id
 AND v.document_id = r.document_id
 AND v.source_sequence = r.source_sequence
 AND v.content_hash = r.content_hash
WHERE r.library_id = ?
  AND r.source_sequence = (
    SELECT MAX(latest.source_sequence) FROM source_versions latest
    WHERE latest.library_id = r.library_id AND latest.document_id = r.document_id
  )
ORDER BY r.document_id, r.start_line`;

export function listLatestEvidenceRecords(
  collab: CollabSqliteEngine,
  libraryId: string,
): EvidenceRecordRow[] {
  return collab.db.prepare(LATEST_RECORDS_SQL).all(libraryId) as EvidenceRecordRow[];
}

/** 库内成员快照键 → 组 ID 映射（按组聚合排序成员编号串；集合精确判同）。 */
export function buildGroupMemberSnapshotMap(
  collab: CollabSqliteEngine,
  libraryId: string,
): Map<string, string> {
  const rows = collab.db
    .prepare(
      "SELECT gm.group_id AS group_id, gm.evidence_id AS evidence_id FROM evidence_group_members gm WHERE gm.library_id = ? ORDER BY gm.group_id, gm.evidence_id",
    )
    .all(libraryId) as Array<{ group_id: string; evidence_id: string }>;
  const snapshots = new Map<string, string>();
  let currentGroup = "";
  let members: string[] = [];
  const flush = () => {
    if (members.length > 0) snapshots.set(members.sort().join("|"), currentGroup);
  };
  for (const row of rows) {
    if (row.group_id !== currentGroup) {
      flush();
      currentGroup = row.group_id;
      members = [];
    }
    members.push(row.evidence_id);
  }
  flush();
  return snapshots;
}

/** 事务内水位复查（并发同集合同版本已完成 → 幂等跳过，不重复记完成）。 */
export function hasCompletionWatermark(
  collab: CollabSqliteEngine,
  libraryId: string,
  inputSetHash: string,
  outputVer: string,
): boolean {
  return (
    collab.db
      .prepare(
        "SELECT 1 AS ok FROM evidence_watermarks WHERE library_id = ? AND input_set_hash = ? AND output_ver = ?",
      )
      .get(libraryId, inputSetHash, outputVer) !== undefined
  );
}

export interface GroupWriteContext {
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
  readonly resolveEventDate?: EvidenceEventDateResolver;
}

/**
 * 组 + 成员 + 事件候选写入核心（无自有事务、无水位写入；供各类事务包装复用）。
 * `withWatermark` 由调用方在自身事务内择一执行——全轮水位只写一次。
 */
function insertGroupsCore(
  ctx: GroupWriteContext,
  groups: readonly EvidenceGroupCompletion[],
  inputSetHash: string,
  outputVer: string,
  now: string,
): string[] {
  const { collab, libraryId } = ctx;
  const insertGroup = collab.db.prepare(
    `INSERT INTO evidence_groups (
       group_id, library_id, topic, target_ref, rationale,
       status, status_reason, analysis_status, analysis_reason,
       model_id, prompt_ver, input_set_hash, output_ver, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'needs_review', '模型候选,待人工核对', 'analyzed', '', ?, ?, ?, ?, ?, ?)`,
  );
  const insertMember = collab.db.prepare(
    "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
  );
  const groupIds: string[] = [];
  const eventSeeds: EvidenceEventCandidateSeed[] = [];
  for (const group of groups) {
    if (group.member_evidence_ids.length < 2) {
      throw new CheesesError(422, "EVIDENCE_GROUP_TOO_SMALL", "候选组不足两个成员，拒绝写入。");
    }
    for (const evidenceId of group.member_evidence_ids) {
      if (!getEvidenceRecord(collab, libraryId, evidenceId)) {
        throw new CheesesError(
          422,
          "EVIDENCE_MEMBER_FORGED",
          `成员编号未登记为真实证据片段（事务回滚）：${evidenceId}`,
        );
      }
    }
    if (!group.member_evidence_ids.includes(group.target_evidence_id)) {
      throw new CheesesError(422, "EVIDENCE_TARGET_INVALID", "候选组目标不在成员集合内。");
    }
    const groupId = `eg_${crypto.randomUUID()}`;
    insertGroup.run(
      groupId,
      libraryId,
      group.topic,
      group.target_evidence_id,
      group.rationale,
      group.model_id,
      group.prompt_ver,
      inputSetHash,
      outputVer,
      now,
      now,
    );
    for (const evidenceId of group.member_evidence_ids) {
      insertMember.run(groupId, libraryId, evidenceId);
    }
    // W4：模型建议的事件种子随组同事务落库；端点不在成员集合内的组不带种子
    //（该组不含本次变更起点，没有新观察主张可记）。
    const seed = group.event;
    if (
      seed &&
      seed.source_evidence_id !== "" &&
      group.member_evidence_ids.includes(seed.source_evidence_id)
    ) {
      eventSeeds.push({
        groupId,
        eventType: seed.event_type,
        sourceEvidenceId: seed.source_evidence_id,
        targetEvidenceId: seed.event_type === "observed" ? null : group.target_evidence_id,
      });
    }
    groupIds.push(groupId);
  }
  if (eventSeeds.length > 0) {
    insertGroupEventCandidatesInTx(collab, libraryId, eventSeeds, now, {
      resolveEventDate: ctx.resolveEventDate,
    });
  }
  return groupIds;
}

/**
 * 校验 + 组 + 成员 + 事件候选 + 完成水位**同一事务**提交（任一失败整体回滚，绝不留半组）；
 * 事务内先查水位（并发同集合已完成则幂等跳过）再插入。仅新建组路径使用。
 */
export function insertGroupsTx(
  ctx: GroupWriteContext,
  groups: readonly EvidenceGroupCompletion[],
  inputSetHash: string,
  outputVer: string,
  now: string,
  withWatermark: boolean,
): string[] {
  const { collab, libraryId } = ctx;
  if (inputSetHash === "" || outputVer === "") {
    throw new CheesesError(
      422,
      "EVIDENCE_COMPLETION_INVALID",
      "完成水位缺少输入集合哈希或输出版本，拒绝写入候选组。",
    );
  }
  const insertWatermark = collab.db.prepare(
    "INSERT OR IGNORE INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
  );
  const tx = collab.db.transaction(() => {
    if (withWatermark && hasCompletionWatermark(collab, libraryId, inputSetHash, outputVer)) {
      return [];
    }
    const groupIds = insertGroupsCore(ctx, groups, inputSetHash, outputVer, now);
    if (withWatermark) {
      insertWatermark.run(libraryId, inputSetHash, outputVer, now);
    }
    return groupIds;
  });
  return tx();
}

/** 同组更新事件写入核心（无自有事务、无水位；供 recordEventUpdatesTx / recordGroupRoundTx 复用）。 */
function insertEventUpdatesCore(
  ctx: GroupWriteContext,
  updates: readonly EvidenceGroupEventUpdate[],
  now: string,
): { insertedCount: number; rejectedCount: number } {
  const summary = insertGroupEventCandidatesInTx(
    ctx.collab,
    ctx.libraryId,
    updates.map((update) => ({
      groupId: update.groupId,
      eventType: update.eventType,
      sourceEvidenceId: update.sourceEvidenceId,
      targetEvidenceId: update.targetEvidenceId,
    })),
    now,
    { resolveEventDate: ctx.resolveEventDate },
  );
  return { insertedCount: summary.insertedCount, rejectedCount: summary.rejectedCount };
}

/**
 * W4 同组更新事务（仅更新路径使用）：水位复查（同集合同版本已完成 → 幂等跳过）→
 * 事件候选写入 → 记完成水位；不另开组、不改组成员，任一失败整体回滚。
 * 返回事件行计数：`insertedCount` 为存活新事件，`rejectedCount` 为重复拒绝行（两者语义
 * 分开，rejected 不是「更新生效」）。
 */
export function recordEventUpdatesTx(
  ctx: GroupWriteContext,
  updates: readonly EvidenceGroupEventUpdate[],
  inputSetHash: string,
  outputVer: string,
  now: string,
): { insertedCount: number; rejectedCount: number } {
  const { collab, libraryId } = ctx;
  if (inputSetHash === "" || outputVer === "") {
    throw new CheesesError(
      422,
      "EVIDENCE_COMPLETION_INVALID",
      "完成水位缺少输入集合哈希或输出版本，拒绝同组更新。",
    );
  }
  const insertWatermark = collab.db.prepare(
    "INSERT OR IGNORE INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
  );
  const tx = collab.db.transaction(() => {
    if (hasCompletionWatermark(collab, libraryId, inputSetHash, outputVer)) {
      return { insertedCount: 0, rejectedCount: 0 };
    }
    const summary = insertEventUpdatesCore(ctx, updates, now);
    insertWatermark.run(libraryId, inputSetHash, outputVer, now);
    return summary;
  });
  return tx();
}

/**
 * W4 整轮事务：新建组 + 同组更新 + 完成**水位只写一次**（复核返修：混合响应同轮此前
 * 先后走两个事务，先写水位导致更新路径水位复查命中、更新事件被静默丢弃且同版本重试
 * 永远补不上）。单事务内：水位复查（幂等跳过）→ 新建组（含事件种子）→ 同组更新事件 →
 * 记水位；任一失败整体回滚。两组写入顺序不影响对级判重（库级判重本事务内可见）。
 */
export function recordGroupRoundTx(
  ctx: GroupWriteContext,
  groups: readonly EvidenceGroupCompletion[],
  updates: readonly EvidenceGroupEventUpdate[],
  inputSetHash: string,
  outputVer: string,
  now: string,
): { groupIds: string[]; insertedCount: number; rejectedCount: number } {
  const { collab, libraryId } = ctx;
  if (inputSetHash === "" || outputVer === "") {
    throw new CheesesError(
      422,
      "EVIDENCE_COMPLETION_INVALID",
      "完成水位缺少输入集合哈希或输出版本，拒绝整轮写入。",
    );
  }
  const insertWatermark = collab.db.prepare(
    "INSERT OR IGNORE INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
  );
  const tx = collab.db.transaction(() => {
    if (hasCompletionWatermark(collab, libraryId, inputSetHash, outputVer)) {
      return { groupIds: [], insertedCount: 0, rejectedCount: 0 };
    }
    const groupIds = insertGroupsCore(ctx, groups, inputSetHash, outputVer, now);
    const summary = insertEventUpdatesCore(ctx, updates, now);
    insertWatermark.run(libraryId, inputSetHash, outputVer, now);
    return { groupIds, insertedCount: summary.insertedCount, rejectedCount: summary.rejectedCount };
  });
  return tx();
}
