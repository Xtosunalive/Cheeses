import type { PassageAnchors, PassageKind, PassageLink } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { parseDocumentPassages } from "./passage-parser.js";
import type { RuntimeDocument } from "./read-model.js";
import { segmentTextForFts } from "./sqlite-fts.js";
import {
  type ActivePassageLinkIndexRow,
  findPassageEventDateOp,
  listActivePassageLinksOp,
  listPassageLinksProjectionStatusOp,
  replacePassageLinksProjectionOp,
} from "./sqlite-passage-links.js";

/**
 * `.cheeses/index.sqlite` v3.6 原段增量索引与查询原语（契约 06 §一.3 / §三.8）：
 * - 按「无段落行 / content_hash 变化」增量触发 `parseDocumentPassages`，未变文档零重解析；
 * - 每轮同步清理已不在当前活跃 `documents` 中的孤立 `passages / fts_passages` 行，
 *   并将 `passage_links_index` 中指向已删文档的 `active` 关联翻为 `needs_review`。
 */

export interface PassageIndexRow {
  readonly passage_id: string;
  readonly document_id: string;
  readonly heading_path: string[];
  readonly passage_kind: PassageKind;
  readonly block_id: string | null;
  readonly start_line: number;
  readonly end_line: number;
  readonly char_count: number;
  readonly passage_hash: string;
  readonly anchors: PassageAnchors;
  readonly event_date: string | null;
  readonly ordinal: number;
}

export interface PassageFtsHitRow extends PassageIndexRow {
  readonly bm25_rank: number;
}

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

function syncPassagesIncrementalOp(
  db: Database.Database,
  activeDocuments: Iterable<RuntimeDocument>,
): { updatedDocs: number; prunedDocs: number } {
  const activeMap = new Map<string, RuntimeDocument>();
  for (const doc of activeDocuments) {
    if (
      doc.document.mount_status === "mounted" &&
      !doc.document.excluded_by_blacklist &&
      doc.content_markdown !== undefined
    ) {
      activeMap.set(doc.document.id, doc);
    }
  }

  const existingRows = db
    .prepare(
      "SELECT document_id, MAX(doc_content_hash) AS doc_content_hash FROM passages GROUP BY document_id",
    )
    .all() as Array<{ document_id: string; doc_content_hash: string }>;

  const existingHashByDoc = new Map<string, string>();
  for (const row of existingRows) {
    existingHashByDoc.set(row.document_id, row.doc_content_hash);
  }

  const orphanDocIds: string[] = [];
  for (const docId of existingHashByDoc.keys()) {
    if (!activeMap.has(docId)) {
      orphanDocIds.push(docId);
    }
  }

  const docsToParse: RuntimeDocument[] = [];
  for (const [docId, doc] of activeMap) {
    const currentHash = doc.document.content_hash ?? doc.document.acknowledged_hash;
    const indexedHash = existingHashByDoc.get(docId);
    if (indexedHash === undefined || indexedHash !== currentHash) {
      docsToParse.push(doc);
    }
  }

  if (orphanDocIds.length === 0 && docsToParse.length === 0) {
    return { updatedDocs: 0, prunedDocs: 0 };
  }

  const insertPassageStmt = db.prepare(
    `INSERT INTO passages (
      passage_id, document_id, doc_content_hash, heading_path_json, passage_kind,
      block_id, start_line, end_line, char_count, passage_hash,
      anchors_json, event_date, ordinal
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertFtsStmt = db.prepare(
    `INSERT INTO fts_passages (
      passage_id, document_id, heading_text, body_segmented, anchors_text
    ) VALUES (?, ?, ?, ?, ?)`,
  );

  const tx = db.transaction(() => {
    for (const orphanId of orphanDocIds) {
      deleteDocumentPassagesOp(db, orphanId);
    }
    for (const doc of docsToParse) {
      writePassagesWithStatements(db, doc, insertPassageStmt, insertFtsStmt);
    }
  });

  tx();
  return { updatedDocs: docsToParse.length, prunedDocs: orphanDocIds.length };
}

function writePassagesWithStatements(
  db: Database.Database,
  doc: RuntimeDocument,
  insertPassageStmt: Database.Statement,
  insertFtsStmt: Database.Statement,
): void {
  const docId = doc.document.id;
  const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash;
  db.prepare("DELETE FROM passages WHERE document_id = ?").run(docId);
  db.prepare("DELETE FROM fts_passages WHERE document_id = ?").run(docId);

  const parsed = parseDocumentPassages({
    documentId: docId,
    relativePath: doc.document.relative_path,
    contentHash,
    markdown: doc.content_markdown ?? "",
  });

  for (const p of parsed) {
    insertPassageStmt.run(
      p.passage_id,
      p.document_id,
      p.doc_content_hash,
      JSON.stringify(p.heading_path),
      p.passage_kind,
      p.block_id,
      p.start_line,
      p.end_line,
      p.char_count,
      p.passage_hash,
      JSON.stringify(p.anchors),
      p.event_date,
      p.ordinal,
    );
    const anchorsText = [
      ...p.anchors.tags,
      ...p.anchors.codes,
      ...p.anchors.versions,
      ...p.anchors.wikilinks,
      ...(p.anchors.project_scope ? [p.anchors.project_scope] : []),
    ].join(" ");
    insertFtsStmt.run(
      p.passage_id,
      p.document_id,
      segmentTextForFts(p.heading_path.join(" ")),
      segmentTextForFts(p.raw_text),
      segmentTextForFts(anchorsText),
    );
  }
}

function queryPassagesFtsOp(
  db: Database.Database,
  matchExpr: string,
  limit = 200,
): PassageFtsHitRow[] {
  if (!matchExpr) return [];
  const rows = db
    .prepare(
      `SELECT p.*, bm25(fts_passages, 0.0, 0.0, 2.0, 1.0, 2.5) AS bm25_rank
       FROM fts_passages f
       JOIN passages p ON p.passage_id = f.passage_id
       WHERE fts_passages MATCH ?
       ORDER BY bm25_rank ASC
       LIMIT ?`,
    )
    .all(matchExpr, limit) as RawPassageRow[];

  return rows.map((row) => ({
    ...hydratePassageRow(row),
    bm25_rank: typeof row.bm25_rank === "number" ? row.bm25_rank : 0,
  }));
}

function getPassageRowByIdOp(db: Database.Database, passageId: string): PassageIndexRow | null {
  const row = db.prepare("SELECT * FROM passages WHERE passage_id = ?").get(passageId) as
    | RawPassageRow
    | undefined;
  return row ? hydratePassageRow(row) : null;
}

function listAdjacentPassageRowsOp(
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

export class SqlitePassageEngine {
  constructor(private readonly getDb: () => Database.Database) {}

  syncIncremental(activeDocuments: Iterable<RuntimeDocument>): {
    updatedDocs: number;
    prunedDocs: number;
  } {
    return syncPassagesIncrementalOp(this.getDb(), activeDocuments);
  }

  queryFts(matchExpr: string, limit = 200): PassageFtsHitRow[] {
    return queryPassagesFtsOp(this.getDb(), matchExpr, limit);
  }

  getById(passageId: string): PassageIndexRow | null {
    return getPassageRowByIdOp(this.getDb(), passageId);
  }

  listAdjacent(
    documentId: string,
    ordinal: number,
    before: number,
    after: number,
  ): { before: PassageIndexRow[]; after: PassageIndexRow[] } {
    return listAdjacentPassageRowsOp(this.getDb(), documentId, ordinal, before, after);
  }

  listPassageLinksProjectionStatus(): Array<{
    link_id: string;
    updated_at: string;
    status: string;
  }> {
    return listPassageLinksProjectionStatusOp(this.getDb());
  }

  listActivePassageLinks(): ActivePassageLinkIndexRow[] {
    return listActivePassageLinksOp(this.getDb());
  }

  findPassageEventDate(
    documentId: string,
    startLine: number,
    endLine: number,
    blockId?: string | null,
  ): string | null {
    return findPassageEventDateOp(this.getDb(), documentId, startLine, endLine, blockId);
  }

  replacePassageLinksProjection(links: readonly PassageLink[]): void {
    replacePassageLinksProjectionOp(this.getDb(), links);
  }
}

export function upsertDocumentPassagesOp(db: Database.Database, doc: RuntimeDocument): void {
  const docId = doc.document.id;
  const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash;

  if (
    doc.document.mount_status !== "mounted" ||
    doc.document.excluded_by_blacklist ||
    doc.content_markdown === undefined
  ) {
    db.prepare("DELETE FROM passages WHERE document_id = ?").run(docId);
    db.prepare("DELETE FROM fts_passages WHERE document_id = ?").run(docId);
    return;
  }

  const existing = db
    .prepare("SELECT MAX(doc_content_hash) AS hash FROM passages WHERE document_id = ?")
    .get(docId) as { hash: string | null } | undefined;
  if (existing?.hash === contentHash) {
    return;
  }

  const insertPassageStmt = db.prepare(
    `INSERT INTO passages (
      passage_id, document_id, doc_content_hash, heading_path_json, passage_kind,
      block_id, start_line, end_line, char_count, passage_hash,
      anchors_json, event_date, ordinal
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertFtsStmt = db.prepare(
    `INSERT INTO fts_passages (
      passage_id, document_id, heading_text, body_segmented, anchors_text
    ) VALUES (?, ?, ?, ?, ?)`,
  );
  writePassagesWithStatements(db, doc, insertPassageStmt, insertFtsStmt);
}

export function deleteDocumentPassagesOp(db: Database.Database, docId: string): void {
  db.prepare("DELETE FROM passages WHERE document_id = ?").run(docId);
  db.prepare("DELETE FROM fts_passages WHERE document_id = ?").run(docId);
  db.prepare(
    "UPDATE passage_links_index SET status = 'needs_review' WHERE source_document_id = ? AND status = 'active'",
  ).run(docId);
  db.prepare(
    "UPDATE passage_links_index SET status = 'needs_review' WHERE target_document_id = ? AND status = 'active'",
  ).run(docId);
}
