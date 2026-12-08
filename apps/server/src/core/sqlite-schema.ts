import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { AI_SCHEMA_DDL_STATEMENTS } from "./sqlite-ai-schema.js";

/**
 * `.cheeses/index.sqlite` derived read-model schema (contract 06 §五, sole authority).
 * - Plain tables are mirrored by drizzle `sqlite-core` definitions below for typed queries;
 *   the AUTHORITATIVE DDL lives in `SCHEMA_DDL_STATEMENTS` and matches the contract field by
 *   field (including inline `UNIQUE(source_root, relative_path)` and every index column).
 * - FTS5 virtual tables cannot be expressed by drizzle and are created via the raw DDL too.
 * - Every table is a non-authoritative derived cache: startup validates `PRAGMA quick_check`
 *   and `schema_meta.schema_version`, and any anomaly rebuilds from the YAML/Markdown truth.
 */

/**
 * M8 升位 "2" -> "1.0.0"（契约 06 §五）：documents 增 `resolved_domain_ids_json`，
 * `pending_concepts` 扩为全列统一承载 wikilink 与 llm_discovery 候选，并新增 5 张本机
 * 运行态表（`ai_runs / synonym_clusters / pending_relations / wiki_drafts / ai_audit_logs`，
 * DDL 见 `sqlite-ai-schema.ts`）。旧 v2 库文件经启动健康检查发现版本失配即整文件丢弃
 * 重建（0.2.5 -> 1.0.0 升级走自动重建）。
 *
 * M13 升位 "1.0.0" -> "1.3.0"（ADR-073，契约 06 §5.1）：派生门禁列收口为
 * `documents.ai_batch_allowed` 与 `concepts.mcp_accessible`（含 `idx_concepts_mcp_gate`
 * 联合索引，替代旧 `ai_accessible_all`）；1.0.0 旧库经 `sqlite-health` 原地升版
 * （ALTER TABLE 增删列 + 重建门禁索引），运行态表与 `pii_tagged` 完整保留。
 */
/**
 * M14 升位 "1.3.0" -> "1.4.0"（ADR-085，契约 06 §5.1）：`pending_concepts` 增
 * `draft_key_points_json` 持久化 LLM 阶段 1 核心要点草稿；`1.0.0 / 1.3.0` 旧库经
 * `sqlite-health` 原地升版，全部运行态表与 `pii_tagged` 完整保留。
 */
/**
 * M15 升位 "1.4.0" -> "2.0.0"（ADR-088 / 契约 06 §6.1）：
 * `documents` 增 `author_user_id`、`concepts` 增 `created_by_user_id / updated_by_user_id`、
 * `pending_concepts` 增 `owner_user_id`；`1.0.0 / 1.3.0 / 1.4.0` 原地升版零丢表，
 * 协作权威表物理隔离至 `.cheeses/collab.sqlite`。
 *
 * M17 增补（ADR-095）：`pending_concepts.suggested_domain_id` 退役（自 M9 起恒空；候选
 * 建议域改由来源文档读取时推导）。不升 `SCHEMA_VERSION`——旧索引库残留该列无害，
 * 健康检查按必备列子集校验（`sqlite-health.ts`）。
 */
/**
 * M19 升位 "2.0.0" -> "2.1.0"（`v2.1` / ARE `CORRELATION` / `ADR-099`，契约 06 §5.2/§6.1）：
 * `ai_audit_logs` 增 `correlation_id`（贯穿 HTTP / MCP / 后台任务的关联 ID，落审计并支撑
 * `GET /api/audit/logs?correlation_id=` 串联查询）+ `idx_ai_audit_correlation` 索引；
 * `1.0.0 / 1.3.0 / 1.4.0 / 2.0.0` 原地升版零丢表，运行态表与 `pii_tagged` 完整保留。
 */
export const SCHEMA_VERSION = "2.1.0";

/** 允许原地升版的历史 schema_version（其余未知旧版仍整文件丢弃重建）。 */
export const UPGRADABLE_SCHEMA_VERSIONS: readonly string[] = ["1.0.0", "1.3.0", "1.4.0", "2.0.0"];

export const SCHEMA_META_KEYS = {
  schemaVersion: "schema_version",
  ontologyVersion: "ontology_version",
  lastSyncedAt: "last_synced_at",
  /** ADR-041：运行时读索引遇坏数据行/坏表时写 "1"，触发自动整库重建并阻断下次启动复用坏文件。 */
  needsRebuild: "needs_rebuild",
} as const;

// --- drizzle sqlite-core table definitions (typed query layer) ---

export const schemaMeta = sqliteTable("schema_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const documentsTable = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    sourceRoot: text("source_root").notNull().default("default"),
    relativePath: text("relative_path").notNull(),
    dirPath: text("dir_path").notNull(),
    title: text("title").notNull(),
    contentHash: text("content_hash"),
    acknowledgedHash: text("acknowledged_hash").notNull(),
    syncStatus: text("sync_status").notNull(),
    mountStatus: text("mount_status").notNull(),
    excludedByBlacklist: integer("excluded_by_blacklist").notNull().default(0),
    sourceTagsJson: text("source_tags_json").notNull().default("[]"),
    wikilinksJson: text("wikilinks_json").notNull().default("[]"),
    // 1.0 新增（契约 06 §5.1）：逻辑知识域计算态与系统级 PII 标记（ADR-056）。
    resolvedDomainIdsJson: text("resolved_domain_ids_json").notNull().default("[]"),
    // v1.3 收口（ADR-073）：云端后台语义编译门禁列（唯一由 core/policy 投影）。
    aiBatchAllowed: integer("ai_batch_allowed").notNull().default(0),
    piiTagged: integer("pii_tagged").notNull().default(0),
    piiHitSummary: text("pii_hit_summary").notNull().default(""),
    authorUserId: text("author_user_id"),
    lastScannedAt: text("last_scanned_at").notNull(),
  },
  (t) => [index("idx_documents_root_dir").on(t.sourceRoot, t.dirPath)],
);

export const conceptsTable = sqliteTable(
  "concepts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    summary: text("summary").notNull(),
    keyPointsJson: text("key_points_json").notNull(),
    aliasesJson: text("aliases_json").notNull(),
    tagsJson: text("tags_json").notNull(),
    domainIdsJson: text("domain_ids_json").notNull(),
    propertiesJson: text("properties_json").notNull(),
    certification: text("certification").notNull(),
    lifecycle: text("lifecycle").notNull().default("active"),
    replacedBy: text("replaced_by"),
    formatStatus: text("format_status").notNull(),
    formatErrorJson: text("format_error_json"),
    notePath: text("note_path").notNull(),
    fileSha256: text("file_sha256").notNull(),
    ontologyVersion: integer("ontology_version").notNull(),
    freeBodyReadonly: text("free_body_readonly").notNull().default(""),
    // v1.3 收口（ADR-073）：当且仅当概念所有所属域均在 mcp_exposure 开放清单内且非默认域时置 1。
    mcpAccessible: integer("mcp_accessible").notNull().default(0),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
  },
  (t) => [
    index("idx_concepts_norm_name").on(t.normalizedName),
    index("idx_concepts_lifecycle_cert").on(t.lifecycle, t.certification),
    // MCP 读侧单点门禁联合索引（数据门：先过滤再计数分页；v1.3 换 mcp_accessible 列）。
    index("idx_concepts_mcp_gate").on(
      t.lifecycle,
      t.certification,
      t.formatStatus,
      t.mcpAccessible,
    ),
  ],
);

export const conceptDomainsTable = sqliteTable(
  "concept_domains",
  {
    conceptId: text("concept_id")
      .notNull()
      .references(() => conceptsTable.id, { onDelete: "cascade" }),
    domainId: text("domain_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.conceptId, t.domainId] })],
);

export const conceptPropertiesTable = sqliteTable(
  "concept_properties",
  {
    conceptId: text("concept_id")
      .notNull()
      .references(() => conceptsTable.id, { onDelete: "cascade" }),
    propKey: text("prop_key").notNull(),
    propValue: text("prop_value").notNull(),
  },
  (t) => [index("idx_concept_props_kv").on(t.propKey, t.propValue)],
);

export const conceptEvidenceTable = sqliteTable(
  "concept_evidence",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    conceptId: text("concept_id")
      .notNull()
      .references(() => conceptsTable.id, { onDelete: "cascade" }),
    documentId: text("document_id").notNull(),
    sourceRoot: text("source_root").notNull().default("default"),
    relativePath: text("relative_path").notNull(),
    dirPath: text("dir_path").notNull(),
    locator: text("locator").notNull(),
    excerpt: text("excerpt").notNull(),
    contentHash: text("content_hash").notNull(),
  },
  (t) => [
    index("idx_evidence_doc_locator").on(t.documentId, t.locator),
    index("idx_evidence_dir").on(t.sourceRoot, t.dirPath),
  ],
);

export const relationsTable = sqliteTable(
  "relations",
  {
    id: text("id").primaryKey(),
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
    relationType: text("relation_type").notNull(),
    rationale: text("rationale").notNull(),
    evidenceJson: text("evidence_json").notNull().default("[]"),
    lifecycle: text("lifecycle").notNull().default("active"),
    ontologyVersion: integer("ontology_version").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_relations_source").on(t.sourceId),
    index("idx_relations_target").on(t.targetId),
  ],
);

export const pendingConceptsTable = sqliteTable(
  "pending_concepts",
  {
    pendingKey: text("pending_key").primaryKey(),
    origin: text("origin").notNull().default("wikilink"),
    runId: text("run_id"),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    draftSummary: text("draft_summary").notNull().default(""),
    draftKeyPointsJson: text("draft_key_points_json").notNull().default("[]"),
    draftPropertiesJson: text("draft_properties_json").notNull().default("{}"),
    ownerUserId: text("owner_user_id"),
    evidenceJson: text("evidence_json").notNull(),
    discoveredAt: text("discovered_at").notNull(),
  },
  (t) => [index("idx_pending_origin").on(t.origin)],
);

export const syncLogsTable = sqliteTable(
  "sync_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    trigger: text("trigger").notNull(),
    startedAt: text("started_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
    status: text("status").notNull(),
    summary: text("summary").notNull(),
  },
  (t) => [index("idx_sync_logs_started_at").on(t.startedAt)],
);

// --- Authoritative raw DDL (contract 06 §五, verbatim) ---

export const SCHEMA_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  source_root TEXT NOT NULL DEFAULT 'default',
  relative_path TEXT NOT NULL,
  dir_path TEXT NOT NULL,
  title TEXT NOT NULL,
  content_hash TEXT,
  acknowledged_hash TEXT NOT NULL,
  sync_status TEXT NOT NULL,
  mount_status TEXT NOT NULL,
  excluded_by_blacklist INTEGER NOT NULL DEFAULT 0,
  source_tags_json TEXT NOT NULL DEFAULT '[]',
  wikilinks_json TEXT NOT NULL DEFAULT '[]',
  resolved_domain_ids_json TEXT NOT NULL DEFAULT '[]',
  ai_batch_allowed INTEGER NOT NULL DEFAULT 0,
  pii_tagged INTEGER NOT NULL DEFAULT 0,
  pii_hit_summary TEXT NOT NULL DEFAULT '',
  author_user_id TEXT,
  last_scanned_at TEXT NOT NULL,
  UNIQUE(source_root, relative_path)
)`,
  "CREATE INDEX IF NOT EXISTS idx_documents_root_dir ON documents(source_root, dir_path)",
  `CREATE TABLE IF NOT EXISTS concepts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  key_points_json TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  domain_ids_json TEXT NOT NULL,
  properties_json TEXT NOT NULL,
  certification TEXT NOT NULL,
  lifecycle TEXT NOT NULL DEFAULT 'active',
  replaced_by TEXT,
  format_status TEXT NOT NULL,
  format_error_json TEXT,
  note_path TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  ontology_version INTEGER NOT NULL,
  free_body_readonly TEXT NOT NULL DEFAULT '',
  mcp_accessible INTEGER NOT NULL DEFAULT 0,
  created_by_user_id TEXT,
  updated_by_user_id TEXT
)`,
  "CREATE INDEX IF NOT EXISTS idx_concepts_norm_name ON concepts(normalized_name)",
  "CREATE INDEX IF NOT EXISTS idx_concepts_lifecycle_cert ON concepts(lifecycle, certification)",
  "CREATE INDEX IF NOT EXISTS idx_concepts_mcp_gate ON concepts(lifecycle, certification, format_status, mcp_accessible)",
  `CREATE TABLE IF NOT EXISTS concept_domains (
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  domain_id TEXT NOT NULL,
  PRIMARY KEY (concept_id, domain_id)
)`,
  `CREATE TABLE IF NOT EXISTS concept_properties (
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  prop_key TEXT NOT NULL,
  prop_value TEXT NOT NULL,
  PRIMARY KEY (concept_id, prop_key)
)`,
  "CREATE INDEX IF NOT EXISTS idx_concept_props_kv ON concept_properties(prop_key, prop_value)",
  `CREATE TABLE IF NOT EXISTS concept_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  source_root TEXT NOT NULL DEFAULT 'default',
  relative_path TEXT NOT NULL,
  dir_path TEXT NOT NULL,
  locator TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  content_hash TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_evidence_doc_locator ON concept_evidence(document_id, locator)",
  "CREATE INDEX IF NOT EXISTS idx_evidence_dir ON concept_evidence(source_root, dir_path)",
  `CREATE TABLE IF NOT EXISTS relations (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  lifecycle TEXT NOT NULL DEFAULT 'active',
  ontology_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_relations_source ON relations(source_id)",
  "CREATE INDEX IF NOT EXISTS idx_relations_target ON relations(target_id)",
  // 契约 06 §5.1 逐字 DDL：pending_concepts 扩为全列，统一承载 AST 双链与 LLM 发现候选
  `CREATE TABLE IF NOT EXISTS pending_concepts (
  pending_key TEXT PRIMARY KEY,
  origin TEXT NOT NULL DEFAULT 'wikilink',
  run_id TEXT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  draft_summary TEXT NOT NULL DEFAULT '',
  draft_key_points_json TEXT NOT NULL DEFAULT '[]',
  draft_properties_json TEXT NOT NULL DEFAULT '{}',
  owner_user_id TEXT,
  evidence_json TEXT NOT NULL,
  discovered_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_pending_origin ON pending_concepts(origin)",
  // 契约 06 §五.7 逐字 DDL：M5 同步历史流水表（顶栏状态胶囊展开回看最近同步结果）
  `CREATE TABLE IF NOT EXISTS sync_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_sync_logs_started_at ON sync_logs(started_at DESC)",
  `CREATE VIRTUAL TABLE IF NOT EXISTS fts_concepts USING fts5(
  concept_id UNINDEXED,
  name,
  aliases_text,
  summary,
  key_points_text,
  tags_text,
  properties_text,
  tokenize = 'unicode61'
)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS fts_documents USING fts5(
  document_id UNINDEXED,
  source_root UNINDEXED,
  relative_path,
  title,
  body_text,
  tokenize = 'unicode61'
)`,
  // 契约 06 §5.2 逐字 DDL：v1.0 新增 5 张本机派生 AI 提案与可过期审计表（sqlite-ai-schema.ts）
  ...AI_SCHEMA_DDL_STATEMENTS,
];

const FTS_DOCUMENTS_TABLE = "fts_documents";
const FTS_CONCEPTS_TABLE = "fts_concepts";

/**
 * Tables (including the two FTS5 virtual tables) fully cleared during a rebuild.
 * `sync_logs` 与 v1.0 新增的 5 张运行态表 is deliberately NOT listed: they are runtime
 * operational ledgers / AI 提案（运行流水）rather than truth projections, so normal
 * `rebuildFromDisk` cycles MUST preserve them (contract 06 §5.3). `pending_concepts` 整表
 * 保留（v2.1 / ADR-097）：重建不清空任何候选——wikilink 行由重发现完成后 `replacePendingAllOp`
 * 单事务差量原子替换（删旧 SQL 见 `PRUNE_WIKILINK_PENDING_SQL`；llm_discovery 过期项剔除见
 * `PRUNE_SUPERSEDED_LLM_PENDING_SQL`），窗口内读侧持续返回既有候选集。
 * Only a full-file discard (quick_check failure / schema_version mismatch at engine open)
 * may lose the ledgers, because the whole file is recreated.
 */
export const ALL_TABLES_FOR_REBUILD = [
  "concept_domains",
  "concept_properties",
  "concept_evidence",
  "concepts",
  "documents",
  "relations",
  FTS_CONCEPTS_TABLE,
  FTS_DOCUMENTS_TABLE,
] as const;

/** Hard cap of retained sync log rows (newest kept, older pruned after each append). */
export const SYNC_LOGS_RETENTION = 200;
/** Default number of recent sync events returned by `listRecentSyncLogs`. */
export const SYNC_LOGS_DEFAULT_LIMIT = 20;
