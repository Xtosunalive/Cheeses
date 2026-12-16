import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * `.cheeses/index.sqlite` v3.6 原段取材派生表（契约 06 §一.3，D22 修订：手工关联投影表已退出）。
 * 独立拆出以保持 `sqlite-schema.ts` ≤ 400 行。
 */

const passagesTable = sqliteTable(
  "passages",
  {
    passageId: text("passage_id").primaryKey(),
    documentId: text("document_id").notNull(),
    docContentHash: text("doc_content_hash").notNull().default(""),
    headingPathJson: text("heading_path_json").notNull().default("[]"),
    passageKind: text("passage_kind").notNull(),
    blockId: text("block_id"),
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    charCount: integer("char_count").notNull(),
    passageHash: text("passage_hash").notNull(),
    anchorsJson: text("anchors_json").notNull().default("{}"),
    eventDate: text("event_date"),
    ordinal: integer("ordinal").notNull(),
  },
  (t) => [
    index("idx_passages_doc_ordinal").on(t.documentId, t.ordinal),
    index("idx_passages_doc_block").on(t.documentId, t.blockId),
    index("idx_passages_event_date").on(t.eventDate),
  ],
);

void passagesTable;

export const PASSAGE_SCHEMA_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS passages (
  passage_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  doc_content_hash TEXT NOT NULL DEFAULT '',
  heading_path_json TEXT NOT NULL DEFAULT '[]',
  passage_kind TEXT NOT NULL,
  block_id TEXT,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  passage_hash TEXT NOT NULL,
  anchors_json TEXT NOT NULL DEFAULT '{}',
  event_date TEXT,
  ordinal INTEGER NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_passages_doc_ordinal ON passages(document_id, ordinal)",
  "CREATE INDEX IF NOT EXISTS idx_passages_doc_block ON passages(document_id, block_id)",
  "CREATE INDEX IF NOT EXISTS idx_passages_event_date ON passages(event_date)",
  `CREATE VIRTUAL TABLE IF NOT EXISTS fts_passages USING fts5(
  passage_id UNINDEXED,
  document_id UNINDEXED,
  heading_text,
  body_segmented,
  anchors_text,
  tokenize = 'unicode61'
)`,
];
