import {
  type AiRun,
  AiRunSchema,
  type AiRunStatus,
  type PendingConcept,
  PendingConceptRowSchema,
  type SynonymCluster,
  SynonymClusterSchema,
  type WikiDraft,
  WikiDraftSchema,
} from "@cheeses/shared";
import type Database from "better-sqlite3";
import { PURGE_EXPIRED_WIKI_DRAFTS_SQL } from "./sqlite-ai-schema.js";

/**
 * `.cheeses/index.sqlite` v1.0 M9 AI 提案（同义归并组 / Wiki 草稿）与 `ai_runs` 写入
 * 原语（契约 06 §5.2；全部仅派生层，绝不写真身；候选关系行原语 M18 拆至
 * `sqlite-pending-relation-ops.ts` 守 ≤ 400 行门禁）。行 ↔ 契约形态的 JSON 列映射
 * 集中在各 `*Row` 解析函数，坏行一律抛错由调用方按需重建（与既有 `listRecent*Op`
 * 的 corrupt 检测同纪律）。
 */

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonObjectAny(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return { ...(parsed as Record<string, unknown>) };
  } catch {
    return {};
  }
}

/** 原始 JSON 数组解析（元素形态交由 Schema 校验，绝不预过滤——evidence 是对象数组）；
 * 与 pending_relations 行映射（sqlite-pending-relation-ops.ts）共用。 */
export function parseJsonArrayAny(raw: unknown): unknown[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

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
    const { $aliases: draftAliasesRaw, ...propertiesAny } = parseJsonObjectAny(
      row.draft_properties_json,
    );
    const draftAliases = Array.isArray(draftAliasesRaw)
      ? draftAliasesRaw.filter((alias): alias is string => typeof alias === "string")
      : [];
    const draftKeyPoints = parseJsonArrayAny(row.draft_key_points_json).filter(
      (point): point is string => typeof point === "string" && point.trim().length > 0,
    );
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
      evidence: parseJsonArrayAny(row.evidence_json),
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

// --- synonym_clusters（阶段 2 同义归并建议） ---

export function insertSynonymClusterOp(db: Database.Database, cluster: SynonymCluster): void {
  db.prepare(
    "INSERT INTO synonym_clusters (cluster_id, run_id, target_mode, primary_key, member_pending_keys_json, rationale, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    cluster.cluster_id,
    cluster.run_id,
    cluster.target_mode,
    cluster.primary_key,
    JSON.stringify(cluster.member_pending_keys),
    cluster.rationale,
    cluster.created_at,
  );
}

export function listSynonymClustersOp(db: Database.Database): SynonymCluster[] {
  const rows = db
    .prepare(
      "SELECT cluster_id, run_id, target_mode, primary_key, member_pending_keys_json, rationale, created_at FROM synonym_clusters ORDER BY created_at DESC, cluster_id DESC",
    )
    .all() as Array<Record<string, unknown>>;
  const out: SynonymCluster[] = [];
  for (const row of rows) {
    const parsed = SynonymClusterSchema.safeParse({
      cluster_id: row.cluster_id,
      run_id: row.run_id,
      target_mode: row.target_mode,
      primary_key: row.primary_key,
      member_pending_keys: parseJsonArray(row.member_pending_keys_json),
      rationale: row.rationale,
      created_at: row.created_at,
    });
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out;
}

export function deleteSynonymClusterOp(db: Database.Database, clusterId: string): boolean {
  const result = db.prepare("DELETE FROM synonym_clusters WHERE cluster_id = ?").run(clusterId);
  return Number(result.changes) > 0;
}

/** 语义归并采纳后清理：删除指向已处理候选的全部集群（含本集群）。 */
export function deleteClustersTouchingPendingsOp(
  db: Database.Database,
  pendingKeys: readonly string[],
): number {
  let removed = 0;
  for (const key of pendingKeys) {
    const result = db
      .prepare(
        "DELETE FROM synonym_clusters WHERE primary_key = ? OR member_pending_keys_json LIKE ?",
      )
      .run(key, `%"${key.replace(/"/g, '\\"')}"%`);
    removed += Number(result.changes);
  }
  return removed;
}

// --- wiki_drafts（LLM Wiki 概念页正文预览草稿，含 CAS 双指纹） ---

export function upsertWikiDraftOp(db: Database.Database, draft: WikiDraft): void {
  db.prepare(
    "INSERT OR REPLACE INTO wiki_drafts (draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256, suggested_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    draft.draft_id,
    draft.concept_id,
    draft.run_id,
    draft.draft_markdown,
    draft.draft_sha256,
    draft.base_file_sha256,
    draft.suggested_mode,
    draft.created_at,
  );
}

export function getWikiDraftByConceptOp(db: Database.Database, conceptId: string) {
  const rows = db
    .prepare(
      "SELECT draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256, suggested_mode, created_at FROM wiki_drafts WHERE concept_id = ?",
    )
    .all(conceptId) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const parsed = WikiDraftSchema.safeParse({
      draft_id: row.draft_id,
      concept_id: row.concept_id,
      run_id: row.run_id,
      draft_markdown: row.draft_markdown,
      draft_sha256: row.draft_sha256,
      base_file_sha256: row.base_file_sha256,
      suggested_mode: row.suggested_mode,
      created_at: row.created_at,
    });
    if (parsed.success) {
      return parsed.data;
    }
  }
  return null;
}

export function getWikiDraftOp(db: Database.Database, draftId: string) {
  const rows = db
    .prepare(
      "SELECT draft_id, concept_id, run_id, draft_markdown, draft_sha256, base_file_sha256, suggested_mode, created_at FROM wiki_drafts WHERE draft_id = ?",
    )
    .all(draftId) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const parsed = WikiDraftSchema.safeParse({
      draft_id: row.draft_id,
      concept_id: row.concept_id,
      run_id: row.run_id,
      draft_markdown: row.draft_markdown,
      draft_sha256: row.draft_sha256,
      base_file_sha256: row.base_file_sha256,
      suggested_mode: row.suggested_mode,
      created_at: row.created_at,
    });
    if (parsed.success) {
      return parsed.data;
    }
  }
  return null;
}

export function deleteWikiDraftOp(db: Database.Database, draftId: string): boolean {
  const result = db.prepare("DELETE FROM wiki_drafts WHERE draft_id = ?").run(draftId);
  return Number(result.changes) > 0;
}

/**
 * v2.1 M19（ARE `DRAFT_LIFECYCLE`，契约 06 §5.6）：清退超龄 Wiki 草稿（TTL 天数参数），
 * 返回删除行数。启动遗留清扫与每次新草稿写入时触发；已确认概念与 CAS 双指纹不受影响。
 */
export function purgeExpiredWikiDraftsOp(db: Database.Database, ttlDays: number): number {
  const result = db.prepare(PURGE_EXPIRED_WIKI_DRAFTS_SQL).run(ttlDays);
  return Number(result.changes);
}
