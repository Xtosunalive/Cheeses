import crypto from "node:crypto";
import { CheesesError } from "@cheeses/shared";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W3 F2 候选证据组写入层（ADR-120 完成四条件 / 契约 06 §一.3 / UI-R9-02）：
 * - 组、成员与完成水位在 collab.sqlite **同一事务**内提交，任一失败整体回滚，
 *   绝不留半组（成员复合外键已强制同库与真实编号，事务层再防御性复检）；
 * - 新候选组 `status = 'needs_review'`（待人工核对，ADR-120：模型只提候选，程序不判有效），
 *   `analysis_status = 'analyzed'` 时模型指纹、提示词版本、输入集合哈希与输出版本必须
 *   齐备（DDL CHECK 同口径，缺一即抛错拒绝写入）；
 * - 完成水位按 `(library_id, input_set_hash, output_ver)` 独立记录：只对实际送模并
 *   成功校验的集合记完成；合法无组也记完成（重发零次）；任何故障或伪造绝不写成功；
 * - 事件候选零写入（W4 未授权）；本层不读全局活动库，绑定目标库 ID（ADR-119）。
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

/** 一条已通过程序校验的候选组（写入形态；事件类型不落组表，事件候选归 W4）。 */
export interface EvidenceGroupCompletion {
  readonly topic: string;
  readonly target_evidence_id: string;
  readonly rationale: string;
  readonly member_evidence_ids: readonly string[];
  readonly model_id: string;
  readonly prompt_ver: string;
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
   * fix5：库内全部候选组的**成员快照键**（排序后成员编号串，集合精确判同）。
   * 用于先验后去重——换模型复算/跨响应重复提案被既有组吸收，不重复建组。
   */
  listGroupMemberSnapshotKeys(): Set<string>;
  hasCompletionWatermark(inputSetHash: string, outputVer: string): boolean;
  /** 合法无组时只记完成水位（幂等，重复分析同集合零重发）。 */
  recordCompletionOnly(inputSetHash: string, outputVer: string, now: string): void;
  /**
   * 组 + 成员 + 完成水位同一事务提交；任一插入失败整体回滚（组与水位都不留）。
   * `inputSetHash` / `outputVer` 为空串时直接抛错（完成四条件缺一不可，ADR-120）。
   */
  recordGroupCompletions(
    groups: readonly EvidenceGroupCompletion[],
    inputSetHash: string,
    outputVer: string,
    now: string,
  ): string[];
}

/** 句柄守卫：与观察写入层同口径，旧运行态关闭后的晚到写入一律拒绝（ADR-119）。 */
function assertGroupStoreOpen(collab: CollabSqliteEngine): void {
  if (!collab.db.open) {
    throw new CheesesError(
      409,
      "EVIDENCE_RUNTIME_CLOSED",
      "历史记录运行态已关闭，候选组晚到写入已拒绝。",
      { remediation: "该候选将在下次有效分析中按完成水位规则重判。" },
    );
  }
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

export function createEvidenceGroupStore(deps: {
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
}): EvidenceGroupStore {
  const { collab, libraryId } = deps;
  const getRecord = (evidenceId: string): EvidenceRecordRow | null =>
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
      .get(libraryId, evidenceId) as EvidenceRecordRow | undefined) ?? null;

  // 预编译语句延迟创建（组合层测试可能以空句柄装配运行态，首用时才触库）。
  type PreparedStatements = {
    insertGroup: import("better-sqlite3").Statement;
    insertMember: import("better-sqlite3").Statement;
    insertWatermark: import("better-sqlite3").Statement;
  };
  let statements: PreparedStatements | null = null;
  function statementsOf() {
    if (!statements) {
      statements = {
        insertGroup: collab.db.prepare(
          `INSERT INTO evidence_groups (
             group_id, library_id, topic, target_ref, rationale,
             status, status_reason, analysis_status, analysis_reason,
             model_id, prompt_ver, input_set_hash, output_ver, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'needs_review', '模型候选,待人工核对', 'analyzed', '', ?, ?, ?, ?, ?, ?)`,
        ),
        insertMember: collab.db.prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
        ),
        insertWatermark: collab.db.prepare(
          "INSERT OR IGNORE INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
        ),
      };
    }
    return statements;
  }

  const store: EvidenceGroupStore = {
    libraryId,
    assertOpen: () => assertGroupStoreOpen(collab),
    listLatestEvidenceRecords: () => {
      assertGroupStoreOpen(collab);
      return collab.db.prepare(LATEST_RECORDS_SQL).all(libraryId) as EvidenceRecordRow[];
    },
    getEvidenceRecordById: (evidenceId) => {
      assertGroupStoreOpen(collab);
      return getRecord(evidenceId);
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
    listGroupMemberSnapshotKeys: () => {
      assertGroupStoreOpen(collab);
      const rows = collab.db
        .prepare(
          "SELECT gm.group_id AS group_id, gm.evidence_id AS evidence_id, gm.rowid AS rid FROM evidence_group_members gm WHERE gm.library_id = ? ORDER BY gm.group_id, gm.evidence_id",
        )
        .all(libraryId) as Array<{ group_id: string; evidence_id: string }>;
      const keys = new Set<string>();
      let currentGroup = "";
      let members: string[] = [];
      const flush = () => {
        if (members.length > 0) keys.add(members.sort().join("|"));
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
      return keys;
    },
    hasCompletionWatermark: (inputSetHash, outputVer) => {
      assertGroupStoreOpen(collab);
      return (
        collab.db
          .prepare(
            "SELECT 1 AS ok FROM evidence_watermarks WHERE library_id = ? AND input_set_hash = ? AND output_ver = ?",
          )
          .get(libraryId, inputSetHash, outputVer) !== undefined
      );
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
      return insertGroupsTx(groups, inputSetHash, outputVer, now, true);
    },
  };
  return store;

  /**
   * 校验 + 组 + 成员 + 完成水位**同一事务**提交（任一失败整体回滚，绝不留半组）；
   * `withWatermark` 时事务内先查水位（并发同集合已完成则幂等跳过）再插入。
   */
  function insertGroupsTx(
    groups: readonly EvidenceGroupCompletion[],
    inputSetHash: string,
    outputVer: string,
    now: string,
    withWatermark: boolean,
  ): string[] {
    if (inputSetHash === "" || outputVer === "") {
      throw new CheesesError(
        422,
        "EVIDENCE_COMPLETION_INVALID",
        "完成水位缺少输入集合哈希或输出版本，拒绝写入候选组。",
      );
    }
    const tx = collab.db.transaction(() => {
      if (withWatermark && hasWatermarkInTx(inputSetHash, outputVer)) return [];
      const groupIds: string[] = [];
      for (const group of groups) {
        if (group.member_evidence_ids.length < 2) {
          throw new CheesesError(422, "EVIDENCE_GROUP_TOO_SMALL", "候选组不足两个成员，拒绝写入。");
        }
        for (const evidenceId of group.member_evidence_ids) {
          if (!getRecord(evidenceId)) {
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
        statementsOf().insertGroup.run(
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
          statementsOf().insertMember.run(groupId, libraryId, evidenceId);
        }
        groupIds.push(groupId);
      }
      if (withWatermark) {
        statementsOf().insertWatermark.run(libraryId, inputSetHash, outputVer, now);
      }
      return groupIds;
    });
    return tx();
  }

  /** 事务内水位复查（并发同集合同版本已完成 → 幂等跳过，不重复记完成）。 */
  function hasWatermarkInTx(inputSetHash: string, outputVer: string): boolean {
    return (
      collab.db
        .prepare(
          "SELECT 1 AS ok FROM evidence_watermarks WHERE library_id = ? AND input_set_hash = ? AND output_ver = ?",
        )
        .get(libraryId, inputSetHash, outputVer) !== undefined
    );
  }
}
