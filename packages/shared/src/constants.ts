export const SPEC_VERSION = "1.0" as const;

export const DEFAULT_DOMAIN_ID = "d0000001-0000-4000-8000-000000000001" as const;
export const DEFAULT_DOMAIN_NAME = "默认知识域" as const;
export const DEFAULT_DOMAIN_DESCRIPTION = "日常个人知识空间" as const;

export const MAX_SOURCE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SUMMARY_LENGTH = 140;
export const MIN_KEY_POINTS = 0;
export const MAX_KEY_POINTS = 5;
export const MAX_CONCEPT_NAME_LENGTH = 80;
export const MAX_CONCEPT_TAGS = 30;
export const MAX_CONCEPT_ALIASES = 30;
export const MAX_CONCEPT_TAG_LENGTH = 50;
export const MAX_CONCEPT_ALIAS_LENGTH = 80;

export const RELATION_TYPES = [
  "BROADER",
  "DEPENDS_ON",
  "PAIRS_WITH",
  "CONTRASTS_WITH",
  "RELATED_TO",
] as const;

export type RelationType = (typeof RELATION_TYPES)[number];

export const RELATION_TYPE_DISPLAY_NAMES: Record<RelationType, string> = {
  BROADER: "属于",
  DEPENDS_ON: "依赖",
  PAIRS_WITH: "配合使用",
  CONTRASTS_WITH: "对比",
  RELATED_TO: "一般相关",
};

/**
 * 自定义关系类型 key 约束（契约 06 §2.1 / VAL-07）：大写字母开头，仅大写字母、
 * 数字与下划线，总长 2–32。`RelationTypeDefSchema.key` 与 `RelationSchema.relation_type`
 * 共用本模式（动态注册校验归 VAL-04 / VAL-07 写侧）。
 */
export const RELATION_TYPE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,31}$/;

export const DEFAULT_RELATION_TYPE_DEFS = RELATION_TYPES.map((key) => ({
  key,
  display_name: RELATION_TYPE_DISPLAY_NAMES[key],
  // 契约 06 §2.1：缺省 acyclic=false，但 BROADER 强制 true（VAL-02 触发）；ai_candidate 缺省 true。
  acyclic: key === "BROADER",
  ai_candidate: true,
}));

/**
 * 关系类型是否成环受控（VAL-02 泛化，ADR-049）：`BROADER` 恒为 true（即使 YAML 显式写
 * false 也强制覆盖），其余类型按 `ontology.yaml#relation_types[].acyclic`（缺省 false）。
 */
export function isAcyclicRelationType(
  key: string,
  defs: readonly { readonly key: string; readonly acyclic?: boolean }[],
): boolean {
  if (key === "BROADER") {
    return true;
  }
  return defs.find((def) => def.key === key)?.acyclic === true;
}

/** 关系类型是否允许 AI 提候选（契约 06 §2.1）：缺省 true，显式 false 才关闭。 */
export function isAiCandidateRelationType(
  key: string,
  defs: readonly { readonly key: string; readonly ai_candidate?: boolean }[],
): boolean {
  return defs.find((def) => def.key === key)?.ai_candidate !== false;
}

/**
 * 计算受 VAL-02 成环管控的关系类型键集合（VAL-02 泛化，ADR-049）：
 * `BROADER` 恒纳入（即使定义缺失或显式 false），其余按各自 `acyclic` 开关。
 */
export function acyclicRelationTypeKeys(
  defs: readonly { readonly key: string; readonly acyclic?: boolean }[],
): ReadonlySet<string> {
  const keys = new Set<string>(["BROADER"]);
  for (const def of defs) {
    if (isAcyclicRelationType(def.key, defs)) {
      keys.add(def.key);
    }
  }
  return keys;
}

/** 关系类型显示名：内置类型返回中文文案，自定义类型回退为 key 本身（零黑话兜底）。 */
export function relationTypeDisplayName(key: string): string {
  return (RELATION_TYPE_DISPLAY_NAMES as Record<string, string>)[key] ?? key;
}

/**
 * 知识域 6 色枚举（契约 06 §2.1）。旧库 `"blue" -> "sky"`、`"purple" -> "violet"`
 * 在解析期自动映射（本表为唯一映射真身）。
 */
export const DOMAIN_COLORS = ["sky", "violet", "pink", "orange", "teal", "amber"] as const;
export type DomainColor = (typeof DOMAIN_COLORS)[number];

export const LEGACY_DOMAIN_COLOR_MAP: Record<string, DomainColor> = {
  blue: "sky",
  purple: "violet",
};

/**
 * System reserved keys that free properties in concept frontmatter MUST NOT hijack (VAL-05).
 */
export const RESERVED_CONCEPT_KEYS = [
  "spec_version",
  "id",
  "domain_ids",
  "name",
  "aliases",
  "summary",
  "tags",
  "certification",
  "ontology_version",
  "properties",
  "evidence",
  "lifecycle",
  "format_status",
  "note_path",
] as const;

export const RESERVED_CONCEPT_KEY_SET: ReadonlySet<string> = new Set<string>(RESERVED_CONCEPT_KEYS);

/**
 * Excluded top-level directories that are never registered or scanned as SourceDocuments (EC-05).
 */
export const EXCLUDED_SOURCE_TOP_DIRS = [
  "concepts",
  "ontology",
  ".git",
  ".obsidian",
  ".cheeses",
] as const;

/**
 * Single source of truth for all HTTP API paths (0.1 baseline + 0.2 M4 search/wakeup + M5).
 * Shared by server routes, web client, and E2E tests to prevent route drift.
 * M5 起（ADR-039）：`POST /api/documents/register` 库内手动登记废除（实时监听取代），
 * 旧 `GET /api/documents` 平铺列表由 `GET /api/documents/tree` 三层钻取树取代；
 * 新增 `/api/settings`（总览）、`/api/settings/ignore-paths`（目录黑名单）、
 * `/api/settings/watcher`（实时监听开关）。
 */
export const API_PATHS = {
  SYSTEM_STATUS: "/api/system/status",
  LIBRARIES: "/api/libraries",
  LIBRARY_BY_ID: "/api/libraries/:id",
  LIBRARY_SWITCH: "/api/libraries/:id/switch",
  LIBRARY_SCAN: "/api/library/scan",
  LIBRARY_REBUILD_INDEX: "/api/library/rebuild-index",

  DOCUMENTS_TREE: "/api/documents/tree",
  DOCUMENT_BY_ID: "/api/documents/:id",
  DOCUMENT_REFERENCES: "/api/documents/:id/references",
  /** v3.7 W5（knowledge.pack）：按读者动态构造的「对照原文」只读知识包（零组返回空包）。 */
  DOCUMENT_EVIDENCE_PACK: "/api/documents/:id/evidence-pack",
  DOCUMENT_ACKNOWLEDGE: "/api/documents/:id/acknowledge",

  SETTINGS: "/api/settings",
  SETTINGS_IGNORE_PATHS: "/api/settings/ignore-paths",
  SETTINGS_WATCHER: "/api/settings/watcher",

  CONCEPTS: "/api/concepts",
  CONCEPTS_PENDING: "/api/concepts/pending",
  CONCEPT_BY_ID: "/api/concepts/:id",
  CONCEPT_PENDING_BY_KEY: "/api/concepts/pending/:pending_key",
  CONCEPTS_CONFIRM: "/api/concepts/confirm",
  CONCEPTS_REJECT: "/api/concepts/reject",
  CONCEPTS_BATCH_CONFIRM: "/api/concepts/batch-confirm",
  CONCEPTS_BATCH_REJECT: "/api/concepts/batch-reject",
  CONCEPT_WAKEUP: "/api/concepts/:id/wakeup",

  RELATIONS: "/api/relations",
  RELATIONS_PENDING: "/api/relations/pending",
  RELATION_BY_ID: "/api/relations/:id",

  GRAPH: "/api/graph",

  SEARCH: "/api/search",

  // --- v1.0 M8 新增（契约 07 §2.1/§2.2） ---
  DOMAINS: "/api/domains",
  DOMAIN_BY_ID: "/api/domains/:id",
  AI_STATUS: "/api/ai/status",
  AI_MODELS_TEST: "/api/ai/models/test",
  SETTINGS_SECURITY: "/api/settings/security",
  SETTINGS_PII: "/api/settings/pii",
  SETTINGS_PII_ITEMS: "/api/settings/pii/items",
  SETTINGS_AUDIT_RETENTION: "/api/settings/audit-retention",
  AUDIT_LOGS: "/api/audit/logs",

  // --- v1.0 M9 新增（契约 07 §2.1/§2.2：两阶段发现 / Wiki 起草 / 归并与候选关系落盘） ---
  AI_DISCOVERY_RUN: "/api/ai/discovery/run",
  AI_WIKI_DRAFT: "/api/ai/wiki/draft",
  AI_WIKI_DRAFT_BY_CONCEPT: "/api/ai/wiki/draft/:concept_id",
  CONCEPT_WIKI_APPLY: "/api/concepts/:id/wiki-apply",
  CONCEPT_CLUSTER_ACCEPT: "/api/concepts/clusters/:cluster_id/accept",
  CONCEPT_CLUSTER_SPLIT: "/api/concepts/clusters/:cluster_id/split",
  RELATION_PENDING_CONFIRM: "/api/relations/pending/:id/confirm",
  RELATION_PENDING_REJECT: "/api/relations/pending/:id/reject",
  SETTINGS_AI_PREFERENCES: "/api/settings/ai-preferences",
  SETTINGS_AI_MODELS: "/api/settings/ai-models",

  // --- v1.3 新增（ADR-073 / 契约 07 §2.1：独立访问策略 ai_processing 与 mcp_exposure） ---
  SETTINGS_ACCESS_POLICY: "/api/settings/access-policy",

  // --- v3.7 W3 新增（ADR-122 / AC-R13-07：自动整理新笔记持续许可，仅本人 Owner） ---
  SETTINGS_EVIDENCE_ORGANIZE: "/api/settings/evidence-organize",
  SETTINGS_EVIDENCE_ORGANIZE_ENABLE: "/api/settings/evidence-organize/enable",
  SETTINGS_EVIDENCE_ORGANIZE_DISABLE: "/api/settings/evidence-organize/disable",
  SETTINGS_EVIDENCE_ORGANIZE_RUN_ONCE: "/api/settings/evidence-organize/run-once",

  // --- v1.0 M10 新增（契约 07 §2.2/§2.3：本机 MCP 安全接入，仅 LocalOwner 管理 + /mcp 数据门） ---
  /** MCP Streamable HTTP 双传输数据门（127.0.0.1 回环，Origin/Host + Bearer 双校验）。 */
  MCP_HTTP_ENDPOINT: "/mcp",
  MCP_CONNECTION_INFO: "/api/mcp/connection-info",
  MCP_TOKEN_ROTATE: "/api/mcp/token/rotate",
  MCP_CHECK_ANSWERABLE: "/api/mcp/check-answerable",

  // --- v2.0 M18 新增（契约 07 §4.2 / R19 / AC-R19-01：多命名 Bearer 令牌管理，仅 Owner） ---
  MCP_TOKENS: "/api/mcp/tokens",
  MCP_TOKEN_BY_ID: "/api/mcp/tokens/:id",

  // --- v2.0 M15 新增（认证与会话 / 组织与账号 / 整包备份恢复 / 哈希审计链校验） ---
  AUTH_STATUS: "/api/auth/status",
  AUTH_BOOTSTRAP_OWNER: "/api/auth/bootstrap-owner",
  AUTH_LOGIN: "/api/auth/login",
  AUTH_LOGOUT: "/api/auth/logout",
  AUTH_OIDC_LOGIN: "/api/auth/oidc/login",
  AUTH_OIDC_CALLBACK: "/api/auth/oidc/callback",
  ORG_USERS: "/api/org/users",
  ORG_DEPARTMENTS: "/api/org/departments",
  ORG_SYNC: "/api/org/sync",
  ORG_ACCOUNTS: "/api/org/accounts",
  ORG_ACCOUNT_BY_ID: "/api/org/accounts/:id",
  BACKUP_EXPORT: "/api/backup/export",
  BACKUP_RESTORE_CHECK: "/api/backup/restore/check",
  BACKUP_RESTORE_RUN: "/api/backup/restore/run",
  AUDIT_CHAIN_VERIFY: "/api/audit/chain/verify",

  // --- v2.0 M16 新增（ADR-090 / ADR-094：Glossary 域维护者、资产树、概念观测/活动、文档作者归属） ---
  DOCUMENT_AUTHOR: "/api/documents/:id/author",
  DOMAIN_STEWARDS: "/api/domains/:id/stewards",
  DOMAIN_ASSETS_TREE: "/api/domains/:id/assets-tree",
  CONCEPT_OBSERVABILITY: "/api/concepts/:id/observability",
  CONCEPT_ACTIVITY: "/api/concepts/:id/activity",

  // --- v2.0 M17 新增（ADR-088 / ADR-091 / ADR-094：变更提案队列与增量游标轮询） ---
  GOVERNANCE_PROPOSALS: "/api/governance/proposals",
  GOVERNANCE_PROPOSAL_BY_ID: "/api/governance/proposals/:id",
  GOVERNANCE_PROPOSAL_APPROVE: "/api/governance/proposals/:id/approve",
  GOVERNANCE_PROPOSAL_REJECT: "/api/governance/proposals/:id/reject",
  GOVERNANCE_PROPOSAL_WITHDRAW: "/api/governance/proposals/:id/withdraw",
  SYSTEM_CHANGES_SINCE: "/api/system/changes-since",

  // --- v3.0 M22 新增（VAL-16：单飞异步批量发现作业启动与只读轮询） ---
  AI_DISCOVERY_JOBS: "/api/ai/discovery/jobs",
  AI_DISCOVERY_JOB_BY_ID: "/api/ai/discovery/jobs/:job_id",

  // --- v3.0 M23 新增（VAL-14 / VAL-15：确定性去重候选与共现/拓扑建图建议预览） ---
  ASSIST_DEDUPE: "/api/assist/dedupe",
  ASSIST_DEDUPE_ACCEPT: "/api/assist/dedupe/accept",
  ASSIST_DEDUPE_BATCH_ACCEPT: "/api/assist/dedupe/batch-accept",
  ASSIST_DEDUPE_REJECT: "/api/assist/dedupe/reject",
  ASSIST_RELATION_SUGGESTIONS: "/api/assist/relations/suggestions",
  ASSIST_RELATION_PREVIEW: "/api/assist/relations/preview",
  ASSIST_RELATION_ACCEPT: "/api/assist/relations/accept",
  ASSIST_RELATION_REJECT: "/api/assist/relations/reject",

  // --- v3.0 M24 新增（VAL-13：概念类型 C 档系统配置 + 治理清理清单只读派生） ---
  ONTOLOGY_CONCEPT_TYPES: "/api/ontology/concept-types",
  ONTOLOGY_CONCEPT_TYPE_BY_KEY: "/api/ontology/concept-types/:key",
  ASSIST_CLEANUP: "/api/assist/cleanup",

  // --- v3.1 M25 新增（ADR-104 / VAL-17：别名词典 C 档系统配置 + 只读洞察投影） ---
  ONTOLOGY_ALIAS_GLOSSARY: "/api/ontology/alias-glossary",
  ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL: "/api/ontology/alias-glossary/:canonical",
  ASSIST_RELATION_IMPACT_PREVIEW: "/api/assist/relations/impact-preview",
  ASSIST_GRAPH_COMPONENTS: "/api/assist/graph/components",
  ASSIST_FAR_CLUSTER_HINTS: "/api/assist/graph/far-cluster-hints",
  ASSIST_CONCEPT_GROUP_SUMMARIES: "/api/assist/concept-group-summaries",

  // --- v3.6 M35–M37 原段取材、相关记录与问题文件 ---
  PASSAGES_SEARCH: "/api/passages/search",
  PASSAGE_CONTEXT: "/api/passages/:id/context",
  PASSAGE_FOLLOWUPS: "/api/passages/:id/followups",
  PASSAGES_PROBLEM_FILES: "/api/passages/problem-files",
} as const;

export const apiPathHelpers = {
  documentById: (id: string): string => `/api/documents/${encodeURIComponent(id)}`,
  documentReferences: (id: string): string => `/api/documents/${encodeURIComponent(id)}/references`,
  documentEvidencePack: (id: string): string =>
    `/api/documents/${encodeURIComponent(id)}/evidence-pack`,
  documentAcknowledge: (id: string): string =>
    `/api/documents/${encodeURIComponent(id)}/acknowledge`,
  conceptById: (id: string): string => `/api/concepts/${encodeURIComponent(id)}`,
  conceptWikiApply: (id: string): string => `/api/concepts/${encodeURIComponent(id)}/wiki-apply`,
  conceptPendingByKey: (pendingKey: string): string =>
    `/api/concepts/pending/${encodeURIComponent(pendingKey)}`,
  conceptWakeupById: (id: string): string => `/api/concepts/${encodeURIComponent(id)}/wakeup`,
  clusterAccept: (clusterId: string): string =>
    `/api/concepts/clusters/${encodeURIComponent(clusterId)}/accept`,
  clusterSplit: (clusterId: string): string =>
    `/api/concepts/clusters/${encodeURIComponent(clusterId)}/split`,
  relationById: (id: string): string => `/api/relations/${encodeURIComponent(id)}`,
  relationPendingConfirm: (pendingRelId: string): string =>
    `/api/relations/pending/${encodeURIComponent(pendingRelId)}/confirm`,
  relationPendingReject: (pendingRelId: string): string =>
    `/api/relations/pending/${encodeURIComponent(pendingRelId)}/reject`,
  domainById: (id: string): string => `/api/domains/${encodeURIComponent(id)}`,
  mcpTokenById: (tokenId: string): string => `/api/mcp/tokens/${encodeURIComponent(tokenId)}`,
  aiWikiDraftByConcept: (conceptId: string): string =>
    `/api/ai/wiki/draft/${encodeURIComponent(conceptId)}`,
  orgAccountById: (id: string): string => `/api/org/accounts/${encodeURIComponent(id)}`,
  documentAuthor: (id: string): string => `/api/documents/${encodeURIComponent(id)}/author`,
  domainStewards: (id: string): string => `/api/domains/${encodeURIComponent(id)}/stewards`,
  domainAssetsTree: (id: string): string => `/api/domains/${encodeURIComponent(id)}/assets-tree`,
  conceptObservability: (id: string): string =>
    `/api/concepts/${encodeURIComponent(id)}/observability`,
  conceptActivity: (id: string): string => `/api/concepts/${encodeURIComponent(id)}/activity`,
  governanceProposalById: (id: string): string =>
    `/api/governance/proposals/${encodeURIComponent(id)}`,
  governanceProposalApprove: (id: string): string =>
    `/api/governance/proposals/${encodeURIComponent(id)}/approve`,
  governanceProposalReject: (id: string): string =>
    `/api/governance/proposals/${encodeURIComponent(id)}/reject`,
  governanceProposalWithdraw: (id: string): string =>
    `/api/governance/proposals/${encodeURIComponent(id)}/withdraw`,
  aiDiscoveryJobById: (jobId: string): string =>
    `/api/ai/discovery/jobs/${encodeURIComponent(jobId)}`,
  passageContext: (id: string): string => `/api/passages/${encodeURIComponent(id)}/context`,
  passageFollowups: (id: string): string => `/api/passages/${encodeURIComponent(id)}/followups`,
} as const;

/**
 * MCP 只读工具唯一白名单（契约 07 §2.3 / Rule 8，ADR-053）。`domains/mcp` 与 M10
 * 共用本常量做结构性注册校验：严格仅注册这 7 个只读工具，0 写工具、无 `ask_question`。
 */
export const MCP_TOOL_NAMES = [
  "check_readiness",
  "check_answerable",
  "search_concepts",
  "get_concept",
  "get_concept_relations",
  "get_concept_evidence",
  "get_source_excerpt",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export const MCP_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>(MCP_TOOL_NAMES);
