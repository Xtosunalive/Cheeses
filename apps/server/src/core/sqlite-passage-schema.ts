import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * `.cheeses/index.sqlite` v3.6 原段取材与关联投影表（契约 06 §一.3）。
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

const passageLinksIndexTable = sqliteTable(
  "passage_links_index",
  {
    linkId: text("link_id").primaryKey(),
    relationType: text("relation_type").notNull(),
    origin: text("origin").notNull(),
    status: text("status").notNull(),
    sourceDocumentId: text("source_document_id").notNull(),
    sourceBlockId: text("source_block_id"),
    sourceStartLine: integer("source_start_line").notNull(),
    sourceEndLine: integer("source_end_line").notNull(),
    sourceExact: text("source_exact").notNull(),
    targetDocumentId: text("target_document_id").notNull(),
    targetBlockId: text("target_block_id"),
    targetStartLine: integer("target_start_line").notNull(),
    targetEndLine: integer("target_end_line").notNull(),
    targetExact: text("target_exact").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_passage_links_source").on(t.sourceDocumentId, t.status),
    index("idx_passage_links_target").on(t.targetDocumentId, t.status),
  ],
);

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
  `CREATE TABLE IF NOT EXISTS passage_links_index (
  link_id TEXT PRIMARY KEY,
  relation_type TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  source_document_id TEXT NOT NULL,
  source_block_id TEXT,
  source_start_line INTEGER NOT NULL,
  source_end_line INTEGER NOT NULL,
  source_exact TEXT NOT NULL,
  target_document_id TEXT NOT NULL,
  target_block_id TEXT,
  target_start_line INTEGER NOT NULL,
  target_end_line INTEGER NOT NULL,
  target_exact TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_passage_links_source ON passage_links_index(source_document_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_passage_links_target ON passage_links_index(target_document_id, status)",
];
