/**
 * `.cheeses/index.sqlite` v1.0.0 本机派生 AI 运行记录与可过期审计表（契约 06 §5.2 逐字 DDL）。
 * 全部为非权威派生缓存且绝不入 Git；常规真身重建（`rebuildFromDisk`）保留全部本机
 * 运行态表，仅全库损坏或 `schema_version` 升级时整文件重建（sqlite-health 判定）。
 *
 * v3.8 W1（ADR-123）：整链退役 `synonym_clusters`、`pending_relations`、`wiki_drafts`、
 * `discovery_jobs`、`discovery_chunk_cache` 五张旧表；保留 `ai_runs` 与 `ai_audit_logs`
 * 共用 AI 底座。
 */
export const AI_SCHEMA_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS ai_runs (
  run_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL,
  task_type TEXT NOT NULL,
  status TEXT NOT NULL,
  scope_doc_ids_json TEXT NOT NULL DEFAULT '[]',
  doc_hashes_json TEXT NOT NULL DEFAULT '{}',
  pii_redacted_count INTEGER NOT NULL DEFAULT 0,
  pii_skipped_count INTEGER NOT NULL DEFAULT 0,
  filtered_hallucination_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  job_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
)`,
  "CREATE INDEX IF NOT EXISTS idx_ai_runs_task_started ON ai_runs(task_type, started_at DESC)",
  `CREATE TABLE IF NOT EXISTS ai_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  operation TEXT NOT NULL,
  actor TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  request_model TEXT NOT NULL DEFAULT '',
  response_model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER,
  output_tokens INTEGER,
  finish_reason TEXT NOT NULL DEFAULT '',
  correlation_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  ref_ids_json TEXT NOT NULL DEFAULT '[]',
  detail_summary TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_ai_audit_created_at ON ai_audit_logs(created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_ai_audit_correlation ON ai_audit_logs(correlation_id)",
];

/**
 * 常规真身重建（`rebuildFromDisk`）必须保留的本机运行态表（契约 06 §5.3）：
 * `sync_logs`、`ai_runs`、`ai_audit_logs`。
 */
export const RUNTIME_TABLES_PRESERVED_ON_REBUILD = [
  "sync_logs",
  "ai_runs",
  "ai_audit_logs",
] as const;

/** 契约 06 §5.3 审计过期清理 SQL（逐字：参数为保留天数）。 */
export const PRUNE_EXPIRED_AUDIT_SQL =
  "DELETE FROM ai_audit_logs WHERE created_at < datetime('now', '-' || ? || ' days')";

/**
 * wikilink 候选差量替换删旧段（v2.1 / ADR-097 语义修订）：仅供重发现完成后的
 * 「保留 + 单事务原子替换」（`replacePendingAllOp`）使用——重建流程（`clearAndMirror`）
 * 不再先行清空，窗口内读侧持续返回既有候选集（契约 06 §5.3）。
 */
export const PRUNE_WIKILINK_PENDING_SQL = "DELETE FROM pending_concepts WHERE origin = 'wikilink'";
