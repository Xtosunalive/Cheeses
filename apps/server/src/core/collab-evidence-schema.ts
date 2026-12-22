/**
 * `.cheeses/collab.sqlite` v2.3.0 历史证据八表 DDL（v3.7 / ADR-118–120，契约 06 §一.3）。
 * 全部为权威数据，无法从原文重建，`index.sqlite` 不承载；随 `exportSanitizedSnapshot`
 * 整库快照进入备份。字段语义与共享契约一一对应（`packages/shared/src/evidence.ts`）：
 * - `source_versions`：每库每次观察独立 `(library_id, source_sequence)` 主键，带批次 ID 与
 *   初始批标识，零原段观察（excerpt_count = 0）也成行；不按内容唯一，同哈希幂等归程序（W2）；
 * - `evidence_records`：一次摘录按库、文档、观察序号、起止行和范围哈希识别（UNIQUE 幂等），
 *   `(library_id, source_sequence, document_id, content_hash)` 外键强制与源版本行逐字对齐
 *   （真序号配伪造文档或哈希被拒），`excerpt = ''` 表示只留定位与哈希；
 * - `evidence_groups` + `evidence_group_members`：候选证据组；成员经
 *   `(group_id, library_id)` 复合外键强制同库（显式拒绝跨库混组）、经
 *   `(evidence_id, library_id)` 复合外键拒绝伪造编号；`analysis_status = 'analyzed'`
 *   时指纹、提示词版本、输入集合哈希与输出版本必须齐备（CHECK 同口径）；
 * - `evidence_events`：事件候选，固定类型与状态机枚举入库约束，observed 与目标互斥、
 *   其余类型必须带成对目标、target 与前序依赖禁自指、`depends_on_event_id` 限同库同组；
 *   事件源与目标经复合外键强制为本组成员（拒绝同库非本组与跨组引用）并经
 *   `(evidence_id, library_id, source_sequence)` 对齐记录序号；
 * - `evidence_watermarks`：按输入证据集合哈希 + 输出版本独立记完成水位（ADR-120）；
 * - `source_sequence_counters`：每库单调递增观察序号（与写入同事务分配）；
 * - `evidence_history_starts`：历史起点（恢复 2.2.0 旧包后新表为空并记一条，不伪造旧历史）。
 * 全部语句幂等（IF NOT EXISTS / CHECK），旧 2.2.0 库经 2.3.0 前向迁移原地补建；
 * 所有复合外键的子列序与父列唯一索引列序逐位一致。单列 `TEXT PRIMARY KEY` 显式
 * `NOT NULL` 并拒空串（SQLite 主键不自动拒绝 NULL，可插入多行 NULL）。
 */
export const COLLAB_EVIDENCE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS source_versions (
  library_id TEXT NOT NULL,
  source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
  document_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  initial_batch INTEGER NOT NULL DEFAULT 0 CHECK (initial_batch IN (0, 1)),
  excerpt_count INTEGER NOT NULL DEFAULT 0 CHECK (excerpt_count >= 0),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (library_id, source_sequence),
  UNIQUE (library_id, source_sequence, document_id, content_hash)
)`,
  "CREATE INDEX IF NOT EXISTS idx_source_versions_doc ON source_versions(library_id, document_id, source_sequence DESC)",
  `CREATE TABLE IF NOT EXISTS evidence_records (
  evidence_id TEXT PRIMARY KEY NOT NULL CHECK (evidence_id <> ''),
  library_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
  content_hash TEXT NOT NULL,
  start_line INTEGER NOT NULL CHECK (start_line >= 1),
  end_line INTEGER NOT NULL CHECK (end_line >= start_line),
  range_hash TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  excerpt_sha256 TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  UNIQUE (library_id, document_id, source_sequence, start_line, end_line, range_hash),
  UNIQUE (evidence_id, library_id),
  UNIQUE (evidence_id, library_id, source_sequence),
  FOREIGN KEY (library_id, source_sequence, document_id, content_hash)
    REFERENCES source_versions(library_id, source_sequence, document_id, content_hash) ON DELETE CASCADE
)`,
  "CREATE INDEX IF NOT EXISTS idx_evidence_records_doc ON evidence_records(library_id, document_id, source_sequence DESC)",
  `CREATE TABLE IF NOT EXISTS evidence_groups (
  group_id TEXT NOT NULL,
  library_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('valid', 'needs_review', 'stale')),
  status_reason TEXT NOT NULL DEFAULT '',
  analysis_status TEXT NOT NULL CHECK (
    analysis_status IN ('pending', 'analyzed', 'invalid', 'unauthorized')
  ),
  analysis_reason TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  prompt_ver TEXT NOT NULL DEFAULT '',
  input_set_hash TEXT NOT NULL DEFAULT '',
  output_ver TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (group_id, library_id),
  CHECK (
    analysis_status <> 'analyzed'
    OR (model_id <> '' AND prompt_ver <> '' AND input_set_hash <> '' AND output_ver <> '')
  )
)`,
  `CREATE TABLE IF NOT EXISTS evidence_group_members (
  group_id TEXT NOT NULL,
  library_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (group_id, evidence_id),
  UNIQUE (evidence_id, library_id, group_id),
  FOREIGN KEY (group_id, library_id) REFERENCES evidence_groups(group_id, library_id) ON DELETE CASCADE,
  FOREIGN KEY (evidence_id, library_id) REFERENCES evidence_records(evidence_id, library_id) ON DELETE CASCADE
)`,
  "CREATE INDEX IF NOT EXISTS idx_evidence_group_members_evidence ON evidence_group_members(library_id, evidence_id)",
  `CREATE TABLE IF NOT EXISTS evidence_events (
  event_id TEXT PRIMARY KEY NOT NULL CHECK (event_id <> ''),
  library_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('observed', 'supplemented', 'corrected', 'retested', 'conflicted')
  ),
  status TEXT NOT NULL CHECK (
    status IN ('proposed', 'structurally_valid', 'needs_review', 'rejected', 'stale')
  ),
  status_reason TEXT NOT NULL DEFAULT '',
  source_evidence_id TEXT NOT NULL,
  source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
  target_evidence_id TEXT,
  target_sequence INTEGER CHECK (target_sequence IS NULL OR target_sequence >= 1),
  depends_on_event_id TEXT,
  rationale TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (event_id, library_id, group_id),
  CHECK ((target_evidence_id IS NULL) = (target_sequence IS NULL)),
  CHECK ((event_type = 'observed') = (target_evidence_id IS NULL)),
  CHECK (target_evidence_id IS NULL OR target_evidence_id <> source_evidence_id),
  CHECK (depends_on_event_id IS NULL OR depends_on_event_id <> event_id),
  FOREIGN KEY (group_id, library_id) REFERENCES evidence_groups(group_id, library_id) ON DELETE CASCADE,
  FOREIGN KEY (source_evidence_id, library_id, group_id)
    REFERENCES evidence_group_members(evidence_id, library_id, group_id),
  FOREIGN KEY (target_evidence_id, library_id, group_id)
    REFERENCES evidence_group_members(evidence_id, library_id, group_id),
  FOREIGN KEY (source_evidence_id, library_id, source_sequence)
    REFERENCES evidence_records(evidence_id, library_id, source_sequence),
  FOREIGN KEY (target_evidence_id, library_id, target_sequence)
    REFERENCES evidence_records(evidence_id, library_id, source_sequence),
  FOREIGN KEY (depends_on_event_id, library_id, group_id)
    REFERENCES evidence_events(event_id, library_id, group_id)
)`,
  "CREATE INDEX IF NOT EXISTS idx_evidence_events_group ON evidence_events(library_id, group_id, source_sequence)",
  `CREATE TABLE IF NOT EXISTS evidence_watermarks (
  library_id TEXT NOT NULL,
  input_set_hash TEXT NOT NULL,
  output_ver TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  PRIMARY KEY (library_id, input_set_hash, output_ver)
)`,
  `CREATE TABLE IF NOT EXISTS source_sequence_counters (
  library_id TEXT PRIMARY KEY NOT NULL CHECK (library_id <> ''),
  next_sequence INTEGER NOT NULL CHECK (next_sequence >= 1)
)`,
  `CREATE TABLE IF NOT EXISTS evidence_history_starts (
  library_id TEXT PRIMARY KEY NOT NULL CHECK (library_id <> ''),
  started_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT ''
)`,
];
