/**
 * `.cheeses/index.sqlite` v1.0.0 本机派生 AI 提案与可过期审计表（契约 06 §5.2 逐字 DDL）。
 * 全部为非权威派生缓存且绝不入 Git；常规真身重建（`rebuildFromDisk`）保留全部本机
 * 运行态表，仅全库损坏或 `schema_version` 升级时整文件重建（sqlite-health 判定）。
 */

/** v3.0 M22（VAL-16 / 契约 06 §一）：异步批量发现作业与块级派生缓存 DDL。 */
export const DISCOVERY_JOBS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS discovery_jobs (
  job_id TEXT PRIMARY KEY,
  run_id TEXT,
  scope TEXT NOT NULL,
  document_id TEXT,
  status TEXT NOT NULL,
  phase TEXT NOT NULL,
  total_docs INTEGER NOT NULL DEFAULT 0,
  committed_docs INTEGER NOT NULL DEFAULT 0,
  failed_docs INTEGER NOT NULL DEFAULT 0,
  cached_chunks INTEGER NOT NULL DEFAULT 0,
  total_chunks INTEGER NOT NULL DEFAULT 0,
  pending_concepts_added INTEGER NOT NULL DEFAULT 0,
  clusters_added INTEGER NOT NULL DEFAULT 0,
  pending_relations_added INTEGER NOT NULL DEFAULT 0,
  pii_redacted_count INTEGER NOT NULL DEFAULT 0,
  pii_skipped_count INTEGER NOT NULL DEFAULT 0,
  filtered_hallucination_count INTEGER NOT NULL DEFAULT 0,
  incomplete_batches INTEGER NOT NULL DEFAULT 0,
  doc_errors_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
)`,
  "CREATE INDEX IF NOT EXISTS idx_discovery_jobs_status_started ON discovery_jobs(status, started_at DESC)",
  `CREATE TABLE IF NOT EXISTS discovery_chunk_cache (
  doc_hash TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  prompt_ver TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doc_hash, chunk_index, model_id, prompt_ver)
)`,
];

/** 契约 06 §5.2 新增 5 表 + v3.0 M22 2 张异步发现派生表 + 全部索引。 */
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
  `CREATE TABLE IF NOT EXISTS synonym_clusters (
  cluster_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  target_mode TEXT NOT NULL,
  primary_key TEXT NOT NULL,
  member_pending_keys_json TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS pending_relations (
  pending_rel_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  source_ref_kind TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_name TEXT NOT NULL,
  target_ref_kind TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  target_name TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_pending_rel_source ON pending_relations(source_ref)",
  "CREATE INDEX IF NOT EXISTS idx_pending_rel_target ON pending_relations(target_ref)",
  `CREATE TABLE IF NOT EXISTS wiki_drafts (
  draft_id TEXT PRIMARY KEY,
  concept_id TEXT NOT NULL UNIQUE,
  run_id TEXT NOT NULL,
  draft_markdown TEXT NOT NULL,
  draft_sha256 TEXT NOT NULL,
  base_file_sha256 TEXT NOT NULL,
  suggested_mode TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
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
  ...DISCOVERY_JOBS_DDL_STATEMENTS,
];

/**
 * 常规真身重建（`rebuildFromDisk`）必须保留的本机运行态表（契约 06 §5.3 + v3.0 §一）：
 * `sync_logs`、`ai_runs`、`pending_concepts(origin='llm_discovery')`、`synonym_clusters`、
 * `pending_relations`、`wiki_drafts`、`ai_audit_logs`、`discovery_jobs`、`discovery_chunk_cache`。
 */
export const RUNTIME_TABLES_PRESERVED_ON_REBUILD = [
  "sync_logs",
  "ai_runs",
  "synonym_clusters",
  "pending_relations",
  "wiki_drafts",
  "ai_audit_logs",
  "discovery_jobs",
  "discovery_chunk_cache",
] as const;

/** 契约 06 §5.3 审计过期清理 SQL（逐字：参数为保留天数）。 */
export const PRUNE_EXPIRED_AUDIT_SQL =
  "DELETE FROM ai_audit_logs WHERE created_at < datetime('now', '-' || ? || ' days')";

/**
 * v2.1 M19（契约 06 §5.6）：过龄 Wiki 草稿清退 SQL（参数为 TTL 天数；
 * 启动遗留清扫与每次新草稿写入时触发）。
 */
export const PURGE_EXPIRED_WIKI_DRAFTS_SQL =
  "DELETE FROM wiki_drafts WHERE created_at < datetime('now', '-' || ? || ' days')";

/**
 * wikilink 候选差量替换删旧段（v2.1 / ADR-097 语义修订）：仅供重发现完成后的
 * 「保留 + 单事务原子替换」（`replacePendingAllOp`）使用——重建流程（`clearAndMirror`）
 * 不再先行清空，窗口内读侧持续返回既有候选集（契约 06 §5.3）。
 */
export const PRUNE_WIKILINK_PENDING_SQL = "DELETE FROM pending_concepts WHERE origin = 'wikilink'";

/**
 * 重建时剔除过期的 llm_discovery pending（契约 06 §5.3）：命中已确认概念名/别名
 * （归一化）或已驳回概念指纹（归一化）的候选不再复活。参数为 JSON 数组字符串
 * （`json_each` 展开），避免动态拼接占位符。
 */
export const PRUNE_SUPERSEDED_LLM_PENDING_SQL = `DELETE FROM pending_concepts
WHERE origin = 'llm_discovery'
  AND (
    normalized_name IN (SELECT value FROM json_each(?))
    OR normalized_name IN (SELECT value FROM json_each(?))
  )`;
