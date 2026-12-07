export const COLLAB_SCHEMA_VERSION = "2.0.0" as const;

export const COLLAB_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS org_departments (
  dept_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_dept_id TEXT,
  external_ref TEXT UNIQUE,
  synced_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS org_users (
  user_id TEXT PRIMARY KEY,
  external_ref TEXT UNIQUE,
  employee_code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  department_id TEXT REFERENCES org_departments(dept_id),
  role_title TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'local',
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS accounts (
  account_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES org_users(user_id),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '',
  oidc_subject TEXT UNIQUE,
  system_role TEXT NOT NULL DEFAULT 'contributor',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS change_proposals (
  proposal_id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  risk_tier TEXT NOT NULL,
  submitter_user_id TEXT NOT NULL,
  assignee_steward_ids_json TEXT NOT NULL DEFAULT '[]',
  base_file_sha256 TEXT NOT NULL DEFAULT '',
  base_snapshot_json TEXT NOT NULL DEFAULT '{}',
  patch_payload_json TEXT NOT NULL DEFAULT '{}',
  conflict_fields_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  reviewer_user_id TEXT,
  review_comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  resolved_at TEXT
)`,
  "CREATE INDEX IF NOT EXISTS idx_proposals_status ON change_proposals(status, created_at DESC)",
  `CREATE TABLE IF NOT EXISTS activity_events (
  event_id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_activity_target ON activity_events(target_kind, target_id, created_at DESC)",
  `CREATE TABLE IF NOT EXISTS hash_audit_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action_id TEXT NOT NULL,
  risk_tier TEXT NOT NULL,
  target_ref TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  detail_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)`,
  `CREATE TRIGGER IF NOT EXISTS trg_hash_audit_no_update
BEFORE UPDATE ON hash_audit_entries
BEGIN
  SELECT RAISE(ABORT, 'hash_audit_entries is append-only');
END`,
  `CREATE TRIGGER IF NOT EXISTS trg_hash_audit_no_delete
BEFORE DELETE ON hash_audit_entries
BEGIN
  SELECT RAISE(ABORT, 'hash_audit_entries is append-only');
END`,
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
  token_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scoped_domain_ids_json TEXT NOT NULL DEFAULT '[]',
  created_by_user_id TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS system_change_cursors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS concept_revisions (
  rev_id INTEGER PRIMARY KEY AUTOINCREMENT,
  concept_id TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS idx_concept_revisions_lookup ON concept_revisions(concept_id, file_sha256, rev_id DESC)",
  "CREATE INDEX IF NOT EXISTS idx_concept_revisions_recent ON concept_revisions(concept_id, rev_id DESC)",
  `CREATE TABLE IF NOT EXISTS collab_schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
)`,
];
