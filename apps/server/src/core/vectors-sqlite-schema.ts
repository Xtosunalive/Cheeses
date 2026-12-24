/**
 * `.cheeses/vectors.sqlite` 独立派生向量与分层缓存库 DDL（v3.8 W2，ADR-124 / 契约 06）：
 * - 物理独立于 `index.sqlite` 与 `collab.sqlite`，不进 Git 与常规备份；
 * - 删除或重建 `index.sqlite` 不销毁已算 Embedding，避免重烧云端 API；
 * - 零 Python / 零 `sqlite-vec` 原生扩展，存 `Float32Array` BLOB 并在 Node 进程内点积。
 */

export const VECTORS_SCHEMA_VERSION = 1;

export const VECTORS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS passage_embeddings (
    passage_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    passage_hash TEXT NOT NULL,
    model_id TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    vector_blob BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (passage_id, model_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_passage_embeddings_doc
    ON passage_embeddings(document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_passage_embeddings_model
    ON passage_embeddings(model_id)`,
  `CREATE TABLE IF NOT EXISTS embedding_isolated_passages (
    passage_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    passage_hash TEXT NOT NULL,
    model_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (passage_id, model_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_embedding_isolated_doc
    ON embedding_isolated_passages(document_id)`,
];
