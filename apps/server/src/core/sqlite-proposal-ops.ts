import {
  type AiRun,
  AiRunSchema,
  type AiRunStatus,
  type Evidence,
  type PendingConcept,
  PendingConceptRowSchema,
  PendingRelationSchema,
  type SynonymCluster,
  SynonymClusterSchema,
  type WikiDraft,
  WikiDraftSchema,
} from "@cheeses/shared";
import type Database from "better-sqlite3";

/**
 * `.cheeses/index.sqlite` v1.0 M9 AI 提案（同义归并组 / 候选关系 / Wiki 草稿）与
 * `ai_runs` 写入原语（契约 06 §5.2；全部仅派生层，绝不写真身）。行 ↔ 契约形态的
 * JSON 列映射集中在各 `*Row` 解析函数，坏行一律抛错由调用方按需重建（与既有
 * `listRecent*Op` 的 corrupt 检测同纪律）。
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

/** 原始 JSON 数组解析（元素形态交由 Schema 校验，绝不预过滤——evidence 是对象数组）。 */
function parseJsonArrayAny(raw: unknown): unknown[] {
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
      "SELECT pending_key, origin, run_id, name, normalized_name, draft_summary, draft_key_points_json, draft_properties_json, suggested_domain_id, owner_user_id, evidence_json, discovered_at FROM pending_concepts",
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
      suggested_domain_id:
        typeof row.suggested_domain_id === "string" ? row.suggested_domain_id : "",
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
        suggested_domain_id: rowValue.suggested_domain_id,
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

// --- pending_relations（AI 待确认候选关系；图谱主画布 0 渲染） ---

export function insertPendingRelationOp(db: Database.Database, rel: PendingRelationUpsert): void {
  db.prepare(
    "INSERT INTO pending_relations (pending_rel_id, run_id, source_ref_kind, source_ref, source_name, target_ref_kind, target_ref, target_name, relation_type, rationale, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    rel.pending_rel_id,
    rel.run_id,
    rel.source_ref_kind,
    rel.source_ref,
    rel.source_name,
    rel.target_ref_kind,
    rel.target_ref,
    rel.target_name,
    rel.relation_type,
    rel.rationale,
    JSON.stringify(rel.evidence),
    rel.created_at,
  );
}

export interface PendingRelationUpsert {
  readonly pending_rel_id: string;
  readonly run_id: string;
  readonly source_ref_kind: "concept" | "pending";
  readonly source_ref: string;
  readonly source_name: string;
  readonly target_ref_kind: "concept" | "pending";
  readonly target_ref: string;
  readonly target_name: string;
  readonly relation_type: string;
  readonly rationale: string;
  readonly evidence: readonly Evidence[];
  readonly created_at: string;
}

export function listPendingRelationsOp(db: Database.Database) {
  const rows = db
    .prepare(
      "SELECT pending_rel_id, run_id, source_ref_kind, source_ref, source_name, target_ref_kind, target_ref, target_name, relation_type, rationale, evidence_json, created_at FROM pending_relations ORDER BY created_at DESC, pending_rel_id DESC",
    )
    .all() as Array<Record<string, unknown>>;
  const out = [];
  for (const row of rows) {
    const parsed = PendingRelationSchema.safeParse({
      pending_rel_id: row.pending_rel_id,
      run_id: row.run_id,
      source_ref_kind: row.source_ref_kind,
      source_ref: row.source_ref,
      source_name: row.source_name,
      target_ref_kind: row.target_ref_kind,
      target_ref: row.target_ref,
      target_name: row.target_name,
      relation_type: row.relation_type,
      rationale: row.rationale,
      evidence: parseJsonArrayAny(row.evidence_json),
      created_at: row.created_at,
    });
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out;
}

export function getPendingRelationOp(db: Database.Database, pendingRelId: string) {
  const rows = db
    .prepare(
      "SELECT pending_rel_id, run_id, source_ref_kind, source_ref, source_name, target_ref_kind, target_ref, target_name, relation_type, rationale, evidence_json, created_at FROM pending_relations WHERE pending_rel_id = ?",
    )
    .all(pendingRelId) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const parsed = PendingRelationSchema.safeParse({
      pending_rel_id: row.pending_rel_id,
      run_id: row.run_id,
      source_ref_kind: row.source_ref_kind,
      source_ref: row.source_ref,
      source_name: row.source_name,
      target_ref_kind: row.target_ref_kind,
      target_ref: row.target_ref,
      target_name: row.target_name,
      relation_type: row.relation_type,
      rationale: row.rationale,
      evidence: parseJsonArrayAny(row.evidence_json),
      created_at: row.created_at,
    });
    if (parsed.success) {
      return parsed.data;
    }
  }
  return null;
}

export function deletePendingRelationOp(db: Database.Database, pendingRelId: string): boolean {
  const result = db
    .prepare("DELETE FROM pending_relations WHERE pending_rel_id = ?")
    .run(pendingRelId);
  return Number(result.changes) > 0;
}

/** 候选被确认/驳回/清理后，同步剔除引用了对应候选的其他 pending 关系（防悬空引用）。 */
export function deletePendingRelationsTouchingRefOp(db: Database.Database, ref: string): number {
  const result = db
    .prepare("DELETE FROM pending_relations WHERE source_ref = ? OR target_ref = ?")
    .run(ref, ref);
  return Number(result.changes);
}

/**
 * 候选概念确认落盘为正式概念时（剧本 11③ / ADR-058），将 pending_relations 中指向该
 * pending_key 的端点升级为 (concept, conceptId, conceptName)，并清理可能产生的自指行。
 */
export function promotePendingRelationEndpointOp(
  db: Database.Database,
  pendingKey: string,
  conceptId: string,
  conceptName: string,
): number {
  const r1 = db
    .prepare(
      "UPDATE pending_relations SET source_ref_kind = 'concept', source_ref = ?, source_name = ? WHERE source_ref_kind = 'pending' AND source_ref = ?",
    )
    .run(conceptId, conceptName, pendingKey);
  const r2 = db
    .prepare(
      "UPDATE pending_relations SET target_ref_kind = 'concept', target_ref = ?, target_name = ? WHERE target_ref_kind = 'pending' AND target_ref = ?",
    )
    .run(conceptId, conceptName, pendingKey);
  db.prepare(
    "DELETE FROM pending_relations WHERE source_ref_kind = 'concept' AND target_ref_kind = 'concept' AND source_ref = target_ref",
  ).run();
  return Number(r1.changes) + Number(r2.changes);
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
