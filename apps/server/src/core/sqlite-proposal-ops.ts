import { type PendingConcept, PendingConceptRowSchema } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { parseJsonArrayRaw, parseJsonObject, parseJsonStringArray } from "./json-helpers.js";

/**
 * `.cheeses/index.sqlite` v1.0 M9 AI 提案（同义归并组 / Wiki 草稿）与 `ai_runs` 写入
 * 原语（契约 06 §5.2；全部仅派生层，绝不写真身；候选关系行原语 M18 拆至
 * `sqlite-pending-relation-ops.ts` 守 ≤ 400 行门禁）。行 ↔ 契约形态的 JSON 列映射
 * 集中在各 `*Row` 解析函数：JSON 列解析失败记告警日志并回退空集合，坏行由 Schema 校验跳过。
 */

// --- pending_concepts 全列回读（重建后回填内存镜像与管线去重共用） ---

export function listAllPendingRowsOp(db: Database.Database): PendingConcept[] {
  const rows = db
    .prepare(
      "SELECT pending_key, origin, run_id, name, normalized_name, draft_summary, draft_key_points_json, draft_properties_json, owner_user_id, evidence_json, discovered_at FROM pending_concepts",
    )
    .all() as Array<Record<string, unknown>>;
  const items: PendingConcept[] = [];
  for (const row of rows) {
    // 归并采纳的次词别名从保留键 `$aliases` 还原（写入见 sqlite-rows.pendingRowValues）；
    // 其余键仅保留标量值（自由属性建议）。evidence 是对象数组，交由 Schema 整体校验。
    const { $aliases: draftAliasesRaw, ...propertiesAny } = parseJsonObject(
      row.draft_properties_json,
      "pending_concepts.draft_properties",
    );
    const draftAliases = Array.isArray(draftAliasesRaw)
      ? draftAliasesRaw.filter((alias): alias is string => typeof alias === "string")
      : [];
    const draftKeyPoints = parseJsonArrayRaw(
      row.draft_key_points_json,
      "pending_concepts.draft_key_points",
    ).filter((point): point is string => typeof point === "string" && point.trim().length > 0);
    const properties: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(propertiesAny)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        properties[key] = value;
      }
    }
    const parsed = PendingConceptRowSchema.safeParse({
      pending_key: row.pending_key,
      origin: row.origin,
      run_id: typeof row.run_id === "string" ? row.run_id : "",
      name: row.name,
      normalized_name: row.normalized_name,
      draft_summary: typeof row.draft_summary === "string" ? row.draft_summary : "",
      draft_key_points: draftKeyPoints,
      draft_properties: properties,
      owner_user_id: typeof row.owner_user_id === "string" ? row.owner_user_id : null,
      evidence: parseJsonArrayRaw(row.evidence_json, "pending_concepts.evidence"),
      discovered_at: row.discovered_at,
    });
    if (parsed.success) {
      const rowValue = parsed.data;
      items.push({
        pending_key: rowValue.pending_key,
        origin: rowValue.origin,
        run_id: rowValue.run_id,
        name: rowValue.name,
        certification: "pending",
        draft_summary: rowValue.draft_summary,
        draft_key_points: rowValue.draft_key_points,
        draft_aliases: draftAliases,
        draft_properties: rowValue.draft_properties,
        owner_user_id: rowValue.owner_user_id ?? null,
        evidence: rowValue.evidence,
      });
    }
  }
  return items;
}

/**
 * 候选证据路径保鲜（#76）：仅回写 `evidence_json`，`discovered_at` 等其余列不动
 * （区别于整行替换的 `upsertPendingOp`）。
 */
export function updatePendingEvidenceOp(
  db: Database.Database,
  pendingKey: string,
  evidenceJson: string,
): boolean {
  const result = db
    .prepare("UPDATE pending_concepts SET evidence_json = ? WHERE pending_key = ?")
    .run(evidenceJson, pendingKey);
  return Number(result.changes) > 0;
}
