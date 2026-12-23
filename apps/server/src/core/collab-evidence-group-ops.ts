import { CheesesError, type EVIDENCE_EVENT_TYPES } from "@cheeses/shared";
import type { EvidenceEventDateResolver } from "./collab-evidence-event-ops.js";
import {
  type GroupWriteContext,
  assertGroupStoreOpen,
  buildGroupMemberSnapshotMap,
  getEvidenceRecord,
  hasCompletionWatermark,
  insertGroupsTx,
  listLatestEvidenceRecords,
  recordEventUpdatesTx,
  recordGroupRoundTx,
} from "./collab-evidence-group-tx.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W3 F2 候选证据组写入层门面（ADR-120 完成四条件 / 契约 06 §一.3 / UI-R9-02；
 * 事务真身见 `collab-evidence-group-tx.ts`，事件候选核验见 `collab-evidence-event-ops.ts`）：
 * - 组、成员、事件候选与完成水位同一事务提交，任一失败整体回滚，绝不留半组；
 * - 新候选组 `status = 'needs_review'`（待人工核对，ADR-120：模型只提候选，程序不判有效）；
 * - 完成水位按 `(library_id, input_set_hash, output_ver)` 独立记录：只对实际送模并
 *   成功校验的集合记完成；合法无组也记完成（重发零次）；任何故障或伪造绝不写成功；
 * - W4 起：完成时随模型建议的事件候选同事务落库（程序状态机核验）；同组更新
 *  （同成员快照）只补事件与水位，不另开组；
 * - 本层不读全局活动库，绑定目标库 ID（ADR-119）。
 */

export interface EvidenceRecordRow {
  readonly evidence_id: string;
  readonly document_id: string;
  readonly source_sequence: number;
  readonly content_hash: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly range_hash: string;
  readonly relative_path: string;
}

type EvidenceEventType = (typeof EVIDENCE_EVENT_TYPES)[number];

/** 组完成时随组登记的事件候选种子（W4）：source 为本次变更起点，须为本组成员。 */
interface EvidenceGroupEventSeed {
  readonly event_type: EvidenceEventType;
  readonly source_evidence_id: string;
}

/** 同组更新（W4）：既有组的成员快照与新提案判同时，只补事件不另开组。 */
export interface EvidenceGroupEventUpdate {
  readonly groupId: string;
  readonly eventType: EvidenceEventType;
  readonly sourceEvidenceId: string;
  readonly targetEvidenceId: string | null;
}

/** 一条已通过程序校验的候选组（写入形态；事件候选随组同事务落库，W4 起）。 */
export interface EvidenceGroupCompletion {
  readonly topic: string;
  readonly target_evidence_id: string;
  readonly rationale: string;
  readonly member_evidence_ids: readonly string[];
  readonly model_id: string;
  readonly prompt_ver: string;
  /** 模型建议的事件种子；端点不在成员集合内的组不带种子（无新观察主张可记）。 */
  readonly event?: EvidenceGroupEventSeed | null;
}

export interface EvidenceGroupStore {
  readonly libraryId: string;
  assertOpen(): void;
  /** 该库每文档**最新观察**下的全部证据片段定位（含 relative_path 供可见性过滤）。 */
  listLatestEvidenceRecords(): EvidenceRecordRow[];
  getEvidenceRecordById(evidenceId: string): EvidenceRecordRow | null;
  /** 该片段已归属的候选组 ID（只读；供召回带回已有组与程序比对，不进模型消息）。 */
  listGroupIdsForEvidence(evidenceId: string): string[];
  /**
   * fix5：库内全部候选组的**成员快照键 → 组 ID** 映射（排序后成员编号串，集合精确判同）。
   * 用于先验后去重——换模型复算/跨响应重复提案被既有组吸收；W4 起命中键走同组更新
   * （只补事件不另开组）。
   */
  listGroupMemberSnapshotMap(): Map<string, string>;
  hasCompletionWatermark(inputSetHash: string, outputVer: string): boolean;
  /** 合法无组时只记完成水位（幂等，重复分析同集合零重发）。 */
  recordCompletionOnly(inputSetHash: string, outputVer: string, now: string): void;
  /**
   * 组 + 成员 + 事件候选 + 完成水位同一事务提交；任一插入失败整体回滚（组与水位都不留）。
   * `inputSetHash` / `outputVer` 为空串时直接抛错（完成四条件缺一不可，ADR-120）。
   */
  recordGroupCompletions(
    groups: readonly EvidenceGroupCompletion[],
    inputSetHash: string,
    outputVer: string,
    now: string,
  ): string[];
  /**
   * W4 同组更新：向既有组补写事件候选并记完成水位（同一事务；不另开组、不改组成员）。
   * 水位已存在（同集合同版本已完成）时幂等跳过（计数全零）；端点伪造经事件写入层抛错
   * 整体回滚。计数分开返回：`insertedCount` 存活新事件，`rejectedCount` 重复拒绝行。
   */
  recordGroupEventUpdates(
    updates: readonly EvidenceGroupEventUpdate[],
    inputSetHash: string,
    outputVer: string,
    now: string,
  ): { readonly insertedCount: number; readonly rejectedCount: number };
  /**
   * W4 整轮写入（编排层统一入口）：新建组 + 同组更新 + 完成**水位只写一次**，单事务
   * 原子提交——混合响应同轮此前先后走两个事务会互踩水位、更新事件被静默丢弃。
   * 水位已存在时幂等跳过（零组、零事件）；任一端点伪造整体回滚。
   */
  recordGroupRound(
    groups: readonly EvidenceGroupCompletion[],
    updates: readonly EvidenceGroupEventUpdate[],
    inputSetHash: string,
    outputVer: string,
    now: string,
  ): {
    readonly groupIds: readonly string[];
    readonly insertedCount: number;
    readonly rejectedCount: number;
  };
}

/** 组写入层组合根：绑定目标库 ID 与该库句柄；事件日期解析器随 W4 透传事件状态机。 */
export function createEvidenceGroupStore(deps: {
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
  readonly resolveEventDate?: EvidenceEventDateResolver;
}): EvidenceGroupStore {
  const { collab, libraryId, resolveEventDate } = deps;
  const ctx: GroupWriteContext = { collab, libraryId, resolveEventDate };
  const store: EvidenceGroupStore = {
    libraryId,
    assertOpen: () => assertGroupStoreOpen(collab),
    listLatestEvidenceRecords: () => {
      assertGroupStoreOpen(collab);
      return listLatestEvidenceRecords(collab, libraryId);
    },
    getEvidenceRecordById: (evidenceId) => {
      assertGroupStoreOpen(collab);
      return getEvidenceRecord(collab, libraryId, evidenceId);
    },
    listGroupIdsForEvidence: (evidenceId) => {
      assertGroupStoreOpen(collab);
      return (
        collab.db
          .prepare(
            "SELECT group_id FROM evidence_group_members WHERE library_id = ? AND evidence_id = ?",
          )
          .all(libraryId, evidenceId) as Array<{ group_id: string }>
      ).map((row) => row.group_id);
    },
    listGroupMemberSnapshotMap: () => {
      assertGroupStoreOpen(collab);
      return buildGroupMemberSnapshotMap(collab, libraryId);
    },
    hasCompletionWatermark: (inputSetHash, outputVer) => {
      assertGroupStoreOpen(collab);
      return hasCompletionWatermark(collab, libraryId, inputSetHash, outputVer);
    },
    recordCompletionOnly: (inputSetHash, outputVer, now) => {
      assertGroupStoreOpen(collab);
      if (inputSetHash === "" || outputVer === "") {
        throw new CheesesError(
          422,
          "EVIDENCE_COMPLETION_INVALID",
          "完成水位缺少输入集合哈希或输出版本，拒绝记完成。",
        );
      }
      collab.db
        .prepare(
          "INSERT OR IGNORE INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
        )
        .run(libraryId, inputSetHash, outputVer, now);
    },
    recordGroupCompletions: (groups, inputSetHash, outputVer, now) => {
      assertGroupStoreOpen(collab);
      return insertGroupsTx(ctx, groups, inputSetHash, outputVer, now, true);
    },
    recordGroupEventUpdates: (updates, inputSetHash, outputVer, now) => {
      assertGroupStoreOpen(collab);
      return recordEventUpdatesTx(ctx, updates, inputSetHash, outputVer, now);
    },
    recordGroupRound: (groups, updates, inputSetHash, outputVer, now) => {
      assertGroupStoreOpen(collab);
      return recordGroupRoundTx(ctx, groups, updates, inputSetHash, outputVer, now);
    },
  };
  return store;
}
