import { invalidateEventsForChangedDocumentInTx } from "./collab-evidence-event-invalidate.js";
import type { EvidenceEventDateResolver } from "./collab-evidence-event-ops.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W2/W4 历史证据排除清理（ADR-118 / ADR-120 / 契约 06 §证据留存与恢复）：
 * - 面向该文档**全部**片段记录（含仅定位的空 `excerpt` 行）；
 * - 级联清除关联组的完成水位——按受影响组的 `input_set_hash` 精确删除，不误删同库
 *   其他组的任何 `output_ver` 水位（先删水位：组指纹还在时映射）；
 * - W4 起：事件失效**精确到对**——只有源或目标引用该文档记录的事件转 stale 并按
 *   `depends_on_event_id` 级联下游，独立部分保留并按程序状态机重验（不再整组连坐，
 *   AC-R24-03「D 消失时独立判断保留」）；组在存活成员不足两成员时整组降级（排除触发
 *   按 W2 口径清空主题/目标/理由/指纹并标 invalid，原文已清除不可复原）；
 * - 日期解析器须经调用方透传（采集层装配）：重验缺日期会把「批内正文日期可证」的
 *   事件误判为「先后不明」，未知事实不得充当降级依据；
 * - 全部级联经 SQL 子查询按 `document_id` 定位，不拼历史 ID 的 IN 参数，长库不受
 *   SQLite 变量数限制；先删水位，再失效事件与组（仅 UPDATE，不删组/成员行，外键不
 *   破坏），最后按文档清原文；全部判定由程序完成，不调用模型；
 * - 单事务原子提交，任一失败整体回滚；返回本次真正清掉原文的行数（幂等重跑返回 0）。
 */

export function sanitizeExcludedDocumentInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  maskedPath: string,
  clearedAt: string,
  deps: { readonly resolveEventDate?: EvidenceEventDateResolver } = {},
): number {
  const tx = collab.db.transaction(() => {
    // 1) 脱敏观察行定位（幂等：已脱敏行不再改写，移动不得复活；事件组降级的存活
    //    成员判定依赖该脱敏标识，须先于事件失效执行）
    collab.db
      .prepare(
        "UPDATE source_versions SET relative_path = ? WHERE library_id = ? AND document_id = ? AND relative_path <> ?",
      )
      .run(maskedPath, libraryId, documentId, maskedPath);
    // 2) 先删受影响组的完成水位（此时组指纹还在可映射；不同 output_ver 一并删，
    //    同库其他组的水位不受影响）
    collab.db
      .prepare(
        `DELETE FROM evidence_watermarks WHERE library_id = ? AND input_set_hash IN (
           SELECT DISTINCT input_set_hash FROM evidence_groups
           WHERE library_id = ? AND input_set_hash <> '' AND group_id IN (
             SELECT group_id FROM evidence_group_members WHERE library_id = ? AND evidence_id IN (
               SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?
             )
           )
         )`,
      )
      .run(libraryId, libraryId, libraryId, libraryId, documentId);
    // 3) 事件失效精确到对 + 独立部分重验 + 组存活成员不足两成员整组降级（排除触发）
    invalidateEventsForChangedDocumentInTx(
      collab,
      libraryId,
      documentId,
      "excluded",
      clearedAt,
      deps,
    );
    // 4) 按文档清全部片段原文（含仅定位行），返回真正清掉的行数（幂等重跑为 0）
    const result = collab.db
      .prepare(
        "UPDATE evidence_records SET excerpt = '' WHERE library_id = ? AND document_id = ? AND excerpt <> ''",
      )
      .run(libraryId, documentId);
    return Number(result.changes);
  });
  return tx();
}
