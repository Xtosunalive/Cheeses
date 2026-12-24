/**
 * `.cheeses/vectors.sqlite` 派生分层摘要（L0/L1）与后台任务表 DDL（v3.8 W3）：
 * - 与 `passage_embeddings` 同库存放于 `.cheeses/vectors.sqlite`，物理独立于 `index.sqlite`；
 * - 主键 `(passage_id, model_id, prompt_ver)` 支持多模型/多提示词版本隔离与缓存失效判定；
 * - `summary_jobs` 跟踪后台摘要批处理进度与失败计数。
 */

export const VECTORS_SUMMARY_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS passage_summaries (
    passage_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    passage_hash TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    model_id TEXT NOT NULL,
    prompt_ver TEXT NOT NULL,
    pii_policy_hash TEXT NOT NULL,
    l0_text TEXT NOT NULL,
    l1_facts_json TEXT NOT NULL,
    status TEXT NOT NULL,
    error_message TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (passage_id, model_id, prompt_ver)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_passage_summaries_doc
    ON passage_summaries(document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_passage_summaries_content
    ON passage_summaries(content_hash)`,
  `CREATE TABLE IF NOT EXISTS summary_jobs (
    job_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    trigger_kind TEXT NOT NULL,
    model_id TEXT NOT NULL,
    prompt_ver TEXT NOT NULL,
    total_count INTEGER NOT NULL DEFAULT 0,
    processed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_summary_jobs_status
    ON summary_jobs(status)`,
];
