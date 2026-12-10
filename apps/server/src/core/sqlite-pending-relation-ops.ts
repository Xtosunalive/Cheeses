import { type Evidence, type PendingRelation, PendingRelationSchema } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { parseJsonArrayRaw } from "./json-helpers.js";

/**
 * `.cheeses/index.sqlite` `pending_relations` 行级读写原语（契约 06 §5.2；M18 自
 * `sqlite-proposal-ops.ts` 拆出守 ≤ 400 行门禁）。全部仅派生层，绝不写真身。
 * 行 ↔ 契约形态的 JSON 列映射集中在解析函数，坏行一律跳过由调用方按需重建。
 */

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

/** 候选关系证据路径保鲜（#76）：仅回写 `evidence_json`，其余列不动。 */
export function updatePendingRelationEvidenceOp(
  db: Database.Database,
  pendingRelId: string,
  evidenceJson: string,
): boolean {
  const result = db
    .prepare("UPDATE pending_relations SET evidence_json = ? WHERE pending_rel_id = ?")
    .run(evidenceJson, pendingRelId);
  return Number(result.changes) > 0;
}

/**
 * v2.0 M18（R18 / 剧本 21 ②）：候选关系归属作者推导——存储层无 owner 列，按 evidence
 * 文档归属推导：按 evidence 顺序取首个有归属（author_user_id 非空）的文档作者（确定性），
 * 全无归属/文档已删 → null。作者映射经主键 `IN` 一次查全（无全表扫描，不改变既有查询形态）。
 */
function loadDocumentAuthors(
  db: Database.Database,
  documentIds: readonly string[],
): Map<string, string | null> {
  const unique = [...new Set(documentIds.filter((id) => typeof id === "string" && id.length > 0))];
  const authors = new Map<string, string | null>();
  if (unique.length === 0) {
    return authors;
  }
  const placeholders = unique.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT id, author_user_id FROM documents WHERE id IN (${placeholders})`)
    .all(...unique) as Array<{ id: string; author_user_id: string | null }>;
  for (const row of rows) {
    authors.set(row.id, row.author_user_id ?? null);
  }
  return authors;
}

function resolvePendingRelationOwner(
  evidence: readonly Evidence[],
  authors: Map<string, string | null>,
): string | null {
  for (const ev of evidence) {
    const author = authors.get(ev.document_id);
    if (author) {
      return author;
    }
  }
  return null;
}

export function listPendingRelationsOp(db: Database.Database) {
  const rows = db
    .prepare(
      "SELECT pending_rel_id, run_id, source_ref_kind, source_ref, source_name, target_ref_kind, target_ref, target_name, relation_type, rationale, evidence_json, created_at FROM pending_relations ORDER BY created_at DESC, pending_rel_id DESC",
    )
    .all() as Array<Record<string, unknown>>;
  const parsedRows: Array<{ data: PendingRelation; evidence: Evidence[] }> = [];
  const documentIds: string[] = [];
  for (const row of rows) {
    const evidence = parseJsonArrayRaw(row.evidence_json, "pending_relations.evidence");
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
      evidence,
      created_at: row.created_at,
    });
    if (parsed.success) {
      parsedRows.push({ data: parsed.data, evidence: parsed.data.evidence });
      for (const ev of parsed.data.evidence) {
        documentIds.push(ev.document_id);
      }
    }
  }
  const authors = loadDocumentAuthors(db, documentIds);
  const out = [];
  for (const { data, evidence } of parsedRows) {
    out.push({ ...data, owner_user_id: resolvePendingRelationOwner(evidence, authors) });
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
      evidence: parseJsonArrayRaw(row.evidence_json, "pending_relations.evidence"),
      created_at: row.created_at,
    });
    if (parsed.success) {
      const authors = loadDocumentAuthors(
        db,
        parsed.data.evidence.map((ev) => ev.document_id),
      );
      return {
        ...parsed.data,
        owner_user_id: resolvePendingRelationOwner(parsed.data.evidence, authors),
      };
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
