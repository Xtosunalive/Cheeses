import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W2 历史证据排除清理（ADR-118 / 契约 06 §证据留存与恢复）：
 * - 面向该文档**全部**片段记录（含仅定位的空 `excerpt` 行）；
 * - 级联清除关联组的主题/目标/理由/模型指纹（转 invalid/stale）与**同组全部事件**的理由
 *   （转 stale），完成水位按受影响组的 `input_set_hash` 精确删除——不误删同库其他组的
 *   任何 `output_ver` 水位；
 * - 全部级联经 SQL 子查询按 `document_id` 定位，不拼历史 ID 的 IN 参数，长库不受
 *   SQLite 变量数限制；先删水位（组指纹还在时映射），再清事件与组（仅 UPDATE，
 *   不删组/成员行，外键不破坏），最后按文档清原文；
 * - 单事务原子提交，任一失败整体回滚；返回本次真正清掉原文的行数（幂等重跑返回 0）。
 */

/** 受影响组的定位子查询：本库中含该文档任一片段的候选组。 */
const AFFECTED_GROUP_SUBQUERY = `SELECT group_id FROM evidence_group_members WHERE library_id = ? AND evidence_id IN (
  SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?
)`;

export function sanitizeExcludedDocumentInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  maskedPath: string,
  clearedAt: string,
): number {
  const tx = collab.db.transaction(() => {
    // 1) 脱敏观察行定位（幂等：已脱敏行不再改写，移动不得复活）
    collab.db
      .prepare(
        "UPDATE source_versions SET relative_path = ? WHERE library_id = ? AND document_id = ? AND relative_path <> ?",
      )
      .run(maskedPath, libraryId, documentId, maskedPath);
    // 2) 先删受影响组的完成水位（此时组指纹仍在可映射；不同 output_ver 一并删，
    //    同库其他组的水位不受影响）
    collab.db
      .prepare(
        `DELETE FROM evidence_watermarks WHERE library_id = ? AND input_set_hash IN (
           SELECT DISTINCT input_set_hash FROM evidence_groups
           WHERE library_id = ? AND input_set_hash <> '' AND group_id IN (${AFFECTED_GROUP_SUBQUERY})
         )`,
      )
      .run(libraryId, libraryId, libraryId, libraryId, documentId);
    // 3) 同组全部事件：理由清除并转 stale（不限来源/目标恰为被清理片段的行）
    collab.db
      .prepare(
        `UPDATE evidence_events SET rationale = '', status = 'stale',
           status_reason = ?
         WHERE library_id = ? AND group_id IN (${AFFECTED_GROUP_SUBQUERY})`,
      )
      .run(
        `文档 ${documentId} 已被主动排除，依赖证据降级失效`,
        libraryId,
        libraryId,
        libraryId,
        documentId,
      );
    // 4) 关联组：主题/目标/理由与模型指纹清空（转 invalid）
    collab.db
      .prepare(
        `UPDATE evidence_groups SET topic = '', target_ref = '', rationale = '',
           status = 'stale', status_reason = ?, analysis_status = 'invalid',
           analysis_reason = ?, model_id = '', prompt_ver = '', input_set_hash = '',
           output_ver = '', updated_at = ?
         WHERE library_id = ? AND group_id IN (${AFFECTED_GROUP_SUBQUERY})`,
      )
      .run(
        `文档 ${documentId} 已被主动排除，证据内容与衍生原文已按关联清除`,
        `文档 ${documentId} 已被主动排除，片段原文与衍生原文已清除`,
        clearedAt,
        libraryId,
        libraryId,
        libraryId,
        documentId,
      );
    // 5) 按文档清全部片段原文（含仅定位行），返回真正清掉的行数（幂等重跑为 0）
    const result = collab.db
      .prepare(
        "UPDATE evidence_records SET excerpt = '' WHERE library_id = ? AND document_id = ? AND excerpt <> ''",
      )
      .run(libraryId, documentId);
    return Number(result.changes);
  });
  return tx();
}
