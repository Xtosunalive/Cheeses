import type { PassageAnchors, PassageKind } from "@cheeses/shared";
import type Database from "better-sqlite3";
import type { PassageFtsHitRow, PassageIndexRow } from "./sqlite-passage-ops.js";

interface RawPassageRow {
  passage_id: string;
  document_id: string;
  heading_path_json: string;
  passage_kind: string;
  block_id: string | null;
  start_line: number;
  end_line: number;
  char_count: number;
  passage_hash: string;
  anchors_json: string;
  event_date: string | null;
  ordinal: number;
  bm25_rank?: number;
}

function hydratePassageRow(raw: RawPassageRow): PassageIndexRow {
  let headingPath: string[] = [];
  try {
    const parsed = JSON.parse(raw.heading_path_json);
    if (Array.isArray(parsed)) {
      headingPath = parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    headingPath = [];
  }

  let anchors: PassageAnchors = {
    tags: [],
    codes: [],
    versions: [],
    wikilinks: [],
    project_scope: null,
  };
  try {
    const parsed = JSON.parse(raw.anchors_json) as Partial<PassageAnchors> | null;
    if (parsed && typeof parsed === "object") {
      anchors = {
        tags: Array.isArray(parsed.tags) ? parsed.tags : [],
        codes: Array.isArray(parsed.codes) ? parsed.codes : [],
        versions: Array.isArray(parsed.versions) ? parsed.versions : [],
        wikilinks: Array.isArray(parsed.wikilinks) ? parsed.wikilinks : [],
        project_scope: typeof parsed.project_scope === "string" ? parsed.project_scope : null,
      };
    }
  } catch {
    // fallback to empty anchors
  }

  return {
    passage_id: raw.passage_id,
    document_id: raw.document_id,
    heading_path: headingPath,
    passage_kind: raw.passage_kind as PassageKind,
    block_id: raw.block_id,
    start_line: raw.start_line,
    end_line: raw.end_line,
    char_count: raw.char_count,
    passage_hash: raw.passage_hash,
    anchors,
    event_date: raw.event_date,
    ordinal: raw.ordinal,
  };
}

export function* iteratePassagesFtsOp(
  db: Database.Database,
  matchExpr: string,
  limit?: number,
): Generator<PassageFtsHitRow> {
  if (!matchExpr) return;
  // 取材在可见性过滤后统一排序；仅有上限的关联提示在 SQLite 内先按分数取前 N 条。
  const sql = `SELECT p.*, bm25(fts_passages, 0.0, 0.0, 2.0, 1.0, 2.5) AS bm25_rank
       FROM fts_passages f JOIN passages p ON p.passage_id = f.passage_id
       WHERE fts_passages MATCH ?`;
  const rows =
    limit === undefined
      ? db.prepare(sql).iterate(matchExpr)
      : db.prepare(`${sql} ORDER BY bm25_rank ASC LIMIT ?`).iterate(matchExpr, limit);
  for (const row of rows as Iterable<RawPassageRow>) {
    yield { ...hydratePassageRow(row), bm25_rank: row.bm25_rank ?? 0 };
  }
}

export function getPassageRowByIdOp(
  db: Database.Database,
  passageId: string,
): PassageIndexRow | null {
  const row = db.prepare("SELECT * FROM passages WHERE passage_id = ?").get(passageId) as
    | RawPassageRow
    | undefined;
  return row ? hydratePassageRow(row) : null;
}

/**
 * v3.7 W4 事件候选日期解析用只读查询：文档内与给定行范围相交的全部原段行
 * （原段按行范围分区；相交即覆盖）。供证据事件取正文明确日期，不做任何写入。
 */
export function listPassageRowsInRangeOp(
  db: Database.Database,
  documentId: string,
  startLine: number,
  endLine: number,
): PassageIndexRow[] {
  return (
    db
      .prepare(
        `SELECT * FROM passages
       WHERE document_id = ? AND start_line <= ? AND end_line >= ?
       ORDER BY ordinal ASC`,
      )
      .all(documentId, startLine, endLine) as RawPassageRow[]
  ).map(hydratePassageRow);
}

export function listAdjacentPassageRowsOp(
  db: Database.Database,
  documentId: string,
  ordinal: number,
  before: number,
  after: number,
): { before: PassageIndexRow[]; after: PassageIndexRow[] } {
  const beforeRows =
    before > 0
      ? (
          db
            .prepare(
              `SELECT * FROM passages
             WHERE document_id = ? AND ordinal < ?
             ORDER BY ordinal DESC
             LIMIT ?`,
            )
            .all(documentId, ordinal, before) as RawPassageRow[]
        )
          .reverse()
          .map(hydratePassageRow)
      : [];

  const afterRows =
    after > 0
      ? (
          db
            .prepare(
              `SELECT * FROM passages
             WHERE document_id = ? AND ordinal > ?
             ORDER BY ordinal ASC
             LIMIT ?`,
            )
            .all(documentId, ordinal, after) as RawPassageRow[]
        ).map(hydratePassageRow)
      : [];

  return { before: beforeRows, after: afterRows };
}

export function* iterateAllPassagesOp(db: Database.Database): Iterable<PassageIndexRow> {
  const stmt = db.prepare("SELECT * FROM passages ORDER BY document_id ASC, ordinal ASC");
  for (const row of stmt.iterate() as Iterable<RawPassageRow>) {
    yield hydratePassageRow(row);
  }
}
