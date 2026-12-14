import type { PassageLink } from "@cheeses/shared";
import type Database from "better-sqlite3";

/**
 * `passage_links_index` SQLite 只读投影同步原语（v3.6 M36）。
 */
export function listPassageLinksProjectionStatusOp(db: Database.Database): Array<{
  link_id: string;
  updated_at: string;
  status: string;
}> {
  return db.prepare("SELECT link_id, updated_at, status FROM passage_links_index").all() as Array<{
    link_id: string;
    updated_at: string;
    status: string;
  }>;
}

export function replacePassageLinksProjectionOp(
  db: Database.Database,
  links: readonly PassageLink[],
): void {
  db.transaction(() => {
    db.prepare("DELETE FROM passage_links_index").run();
    const stmt = db.prepare(
      `INSERT INTO passage_links_index (
        link_id, relation_type, origin, status,
        source_document_id, source_block_id, source_start_line, source_end_line, source_exact,
        target_document_id, target_block_id, target_start_line, target_end_line, target_exact,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of links) {
      stmt.run(
        l.id,
        l.relation_type,
        l.origin,
        l.status,
        l.source.document_id,
        l.source.block_id ?? null,
        l.source.last_start_line,
        l.source.last_end_line,
        l.source.selector.exact,
        l.target.document_id,
        l.target.block_id ?? null,
        l.target.last_start_line,
        l.target.last_end_line,
        l.target.selector.exact,
        l.created_by,
        l.created_at,
        l.updated_at,
      );
    }
  })();
}
