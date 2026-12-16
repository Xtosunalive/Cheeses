import type Database from "better-sqlite3";

/**
 * `fts_documents` 候选命中行（从 `sqlite-engine.ts` 拆出的纯 FTS5 只读候选查询模块）。
 * 注意：此处仅负责 SQLite FTS5 候选召回与坏行检测，不包含展示回源、权限过滤或分页编排。
 */
export interface FtsDocumentMatchRow {
  document_id: string;
  source_root: string;
  relative_path: string;
  title: string;
}

export function matchConceptIdsOp(
  db: Pick<Database.Database, "prepare">,
  matchExpr: string,
  limit: number,
  offset: number,
  onCorrupt: (reason: string) => void,
): string[] {
  try {
    const rows = db
      .prepare(
        "SELECT concept_id FROM fts_concepts WHERE fts_concepts MATCH ? ORDER BY rank, concept_id ASC LIMIT ? OFFSET ?",
      )
      .all(matchExpr, limit, Math.max(0, offset)) as Array<{ concept_id: unknown }>;
    const validIds = rows
      .map((row) => row?.concept_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    if (validIds.length !== rows.length) {
      onCorrupt("fts_concepts 返回空或非法 concept_id 坏行");
    }
    return validIds;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function matchDocumentsOp(
  db: Pick<Database.Database, "prepare">,
  matchExpr: string,
  limit: number,
  onCorrupt: (reason: string) => void,
): FtsDocumentMatchRow[] {
  try {
    const rows = db
      .prepare(
        "SELECT document_id, source_root, relative_path, title FROM fts_documents WHERE fts_documents MATCH ? ORDER BY rank LIMIT ?",
      )
      .all(matchExpr, limit) as Array<Record<string, unknown>>;
    const valid: FtsDocumentMatchRow[] = [];
    for (const row of rows) {
      if (
        typeof row?.document_id === "string" &&
        row.document_id.length > 0 &&
        typeof row.source_root === "string" &&
        typeof row.relative_path === "string" &&
        typeof row.title === "string"
      ) {
        valid.push(row as unknown as FtsDocumentMatchRow);
      }
    }
    if (valid.length !== rows.length) {
      onCorrupt("fts_documents 返回非法坏行");
    }
    return valid;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function matchDocumentIdsOp(
  db: Pick<Database.Database, "prepare">,
  matchExpr: string,
  limit: number,
  offset: number,
  onCorrupt: (reason: string) => void,
): string[] {
  try {
    const rows = db
      .prepare(
        "SELECT document_id FROM fts_documents WHERE fts_documents MATCH ? ORDER BY rank, document_id ASC LIMIT ? OFFSET ?",
      )
      .all(matchExpr, limit, Math.max(0, offset)) as Array<{ document_id: unknown }>;
    const validIds = rows
      .map((row) => row?.document_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    if (validIds.length !== rows.length) {
      onCorrupt("fts_documents 返回空或非法 document_id 坏行");
    }
    return validIds;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}
