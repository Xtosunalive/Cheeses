import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W5 知识包只读查询层（`knowledge.pack` 读侧 SQL 真身；契约 07 §五 / ADR-120）：
 * - 只读 SELECT，零写入、零状态机判定——状态与失效均沿用 W3/W4 已落库行；
 * - 投影语义归 `domains/documents/evidence-knowledge-pack.ts`（按读者可见性与实时回读
 *   装配），本层只按库与文档/片段定位取行，绝不读全局活动库（ADR-119）；
 * - MCP 域绝不 import 本模块（ADR-117：本版 MCP 零历史证据读取，守卫测试锁定）。
 */

/** 组行（读侧投影输入；topic/target_ref 可能为空串=已被排除清理降级）。 */
interface EvidenceGroupReadRow {
  readonly group_id: string;
  readonly topic: string;
  readonly target_ref: string;
  readonly rationale: string;
  readonly status: string;
  readonly status_reason: string;
  readonly analysis_status: string;
  readonly analysis_reason: string;
}

/** 成员行：片段定位 + 所在观察行（初始批标识供事件缺口展示，ADR-119）。 */
export interface EvidenceGroupMemberReadRow {
  readonly evidence_id: string;
  readonly document_id: string;
  readonly source_sequence: number;
  readonly content_hash: string;
  readonly relative_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly range_hash: string;
  readonly initial_batch: number;
  readonly observed_at: string;
}

/** 事件行（含终态；投影侧按可见性与状态过滤）。 */
export interface EvidenceEventReadRow {
  readonly event_id: string;
  readonly event_type: string;
  readonly status: string;
  readonly status_reason: string;
  readonly source_evidence_id: string;
  readonly source_sequence: number;
  readonly target_evidence_id: string | null;
  readonly target_sequence: number | null;
  readonly depends_on_event_id: string | null;
  readonly rationale: string;
}

/**
 * 含指定文档任一片段记录的组 ID（子查询定位，禁止全库逐组扫描：知识包与取材候选
 * 发现都必须先按当前对象 SQL 定位相关组）。
 */
export function listGroupIdsContainingDocument(
  collab: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
): string[] {
  return (
    collab.db
      .prepare(
        `SELECT DISTINCT m.group_id AS group_id FROM evidence_group_members m
         JOIN evidence_records r ON r.library_id = m.library_id AND r.evidence_id = m.evidence_id
         WHERE m.library_id = ? AND r.document_id = ?`,
      )
      .all(libraryId, documentId) as Array<{ group_id: string }>
  ).map((row) => row.group_id);
}

/**
 * 按命中定位批量取「仍为最新观察」的片段记录（取材候选发现专用：只按检索命中的
 * 具体定位逐点查询，绝不逐块读取全库清单）。
 */
export function findLatestEvidenceRecordsAtLocations(
  collab: CollabSqliteEngine,
  libraryId: string,
  locations: ReadonlyArray<{
    readonly documentId: string;
    readonly startLine: number;
    readonly endLine: number;
  }>,
): EvidenceGroupMemberReadRow[] {
  const stmt = collab.db.prepare(
    `SELECT r.evidence_id, r.document_id, r.source_sequence, r.content_hash,
            v.relative_path, r.start_line, r.end_line, r.range_hash,
            v.initial_batch, v.observed_at
     FROM evidence_records r
     JOIN source_versions v
       ON v.library_id = r.library_id AND v.document_id = r.document_id
      AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
     WHERE r.library_id = ? AND r.document_id = ? AND r.start_line = ? AND r.end_line = ?
       AND r.source_sequence = (
         SELECT MAX(latest.source_sequence) FROM source_versions latest
         WHERE latest.library_id = r.library_id AND latest.document_id = r.document_id
       )`,
  );
  const out: EvidenceGroupMemberReadRow[] = [];
  for (const location of locations) {
    for (const row of stmt.all(
      libraryId,
      location.documentId,
      location.startLine,
      location.endLine,
    )) {
      out.push(row as EvidenceGroupMemberReadRow);
    }
  }
  return out;
}

/** 单文档最新观察序号（取材重核用：按具体身份点查，不做全库聚合）。 */
export function latestSequenceForDocument(
  collab: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
): number | null {
  const row = collab.db
    .prepare(
      "SELECT MAX(source_sequence) AS max_seq FROM source_versions WHERE library_id = ? AND document_id = ?",
    )
    .get(libraryId, documentId) as { max_seq: number | null } | undefined;
  return row?.max_seq == null ? null : Number(row.max_seq);
}

/** 组 ID → 组行（含状态；取材侧排除 stale 组与自证组用）。 */
export function getEvidenceGroupRows(
  collab: CollabSqliteEngine,
  libraryId: string,
  groupIds: readonly string[],
): Map<string, EvidenceGroupReadRow & { created_at: string }> {
  const result = new Map<string, EvidenceGroupReadRow & { created_at: string }>();
  for (const groupId of groupIds) {
    const row = collab.db
      .prepare(
        `SELECT group_id, topic, target_ref, rationale, status, status_reason,
                analysis_status, analysis_reason, created_at
         FROM evidence_groups WHERE library_id = ? AND group_id = ?`,
      )
      .get(libraryId, groupId) as (EvidenceGroupReadRow & { created_at: string }) | undefined;
    if (row) result.set(groupId, row);
  }
  return result;
}

/**
 * collab.sqlite 物理上每库一文件（ADR-118/119）：取库内任一观察行即可解析绑定库 ID；
 * 零观察（命令内核无库 ID 依赖的场景）返回 null，调用方跳过失效即可。
 */
export function resolveBoundLibraryId(collab: CollabSqliteEngine): string | null {
  const row = collab.db.prepare("SELECT library_id AS id FROM source_versions LIMIT 1").get() as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

/** 组成员装配（片段 + 观察行 join；masked 排除行原样返回，投影侧按 relative_path 过滤）。 */
export function listEvidenceGroupMembers(
  collab: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
): EvidenceGroupMemberReadRow[] {
  return collab.db
    .prepare(
      `SELECT r.evidence_id, r.document_id, r.source_sequence, r.content_hash,
              v.relative_path, r.start_line, r.end_line, r.range_hash,
              v.initial_batch, v.observed_at
       FROM evidence_group_members m
       JOIN evidence_records r ON r.library_id = m.library_id AND r.evidence_id = m.evidence_id
       JOIN source_versions v
         ON v.library_id = r.library_id AND v.document_id = r.document_id
        AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
       WHERE m.library_id = ? AND m.group_id = ?
       ORDER BY r.source_sequence, r.evidence_id`,
    )
    .all(libraryId, groupId) as EvidenceGroupMemberReadRow[];
}

/** 组事件行（全部状态；rejected 行仅作程序可追溯，投影侧按需过滤）。 */
export function listEvidenceGroupEvents(
  collab: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
): EvidenceEventReadRow[] {
  return collab.db
    .prepare(
      `SELECT event_id, event_type, status, status_reason, source_evidence_id,
              source_sequence, target_evidence_id, target_sequence,
              depends_on_event_id, rationale
       FROM evidence_events WHERE library_id = ? AND group_id = ?
       ORDER BY created_at, event_id`,
    )
    .all(libraryId, groupId) as EvidenceEventReadRow[];
}

/** 每文档最新观察序号（成员「仍为最新观察」判定，与失效引擎同口径）。 */
export function latestSequenceByDocument(
  collab: CollabSqliteEngine,
  libraryId: string,
): Map<string, number> {
  const rows = collab.db
    .prepare(
      `SELECT document_id, MAX(source_sequence) AS max_seq
       FROM source_versions WHERE library_id = ? GROUP BY document_id`,
    )
    .all(libraryId) as Array<{ document_id: string; max_seq: number }>;
  return new Map(rows.map((row) => [row.document_id, Number(row.max_seq)]));
}

/**
 * 历史起点（恢复 2.2.0 旧包后有值且界面须提示「历史记录无法从原文重建」）。
 * `initial_batch` 边界行（W2 首采登记）不是恢复起点：新装库不提示历史缺失，仅
 * `reason <> 'initial_batch'` 的恢复起点行对外投影。
 */
export function getEvidenceHistoryStart(
  collab: CollabSqliteEngine,
  libraryId: string,
): string | null {
  const row = collab.db
    .prepare(
      "SELECT started_at FROM evidence_history_starts WHERE library_id = ? AND reason <> 'initial_batch'",
    )
    .get(libraryId) as { started_at: string } | undefined;
  return row?.started_at ?? null;
}
