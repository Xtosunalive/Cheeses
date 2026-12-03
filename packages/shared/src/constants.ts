export const SPEC_VERSION = "1.0" as const;

export const DEFAULT_DOMAIN_ID = "d0000001-0000-4000-8000-000000000001" as const;
export const DEFAULT_DOMAIN_NAME = "默认知识域" as const;
export const DEFAULT_DOMAIN_DESCRIPTION = "0.1 默认个人知识空间" as const;

export const MAX_SOURCE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SUMMARY_LENGTH = 140;
export const MIN_KEY_POINTS = 1;
export const MAX_KEY_POINTS = 5;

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

export const DEFAULT_RELATION_TYPE_DEFS = RELATION_TYPES.map((key) => ({
  key,
  display_name: RELATION_TYPE_DISPLAY_NAMES[key],
}));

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
  LIBRARY_SCAN: "/api/library/scan",
  LIBRARY_REBUILD_INDEX: "/api/library/rebuild-index",

  DOCUMENTS_TREE: "/api/documents/tree",
  DOCUMENT_BY_ID: "/api/documents/:id",
  DOCUMENT_ACKNOWLEDGE: "/api/documents/:id/acknowledge",

  SETTINGS: "/api/settings",
  SETTINGS_IGNORE_PATHS: "/api/settings/ignore-paths",
  SETTINGS_WATCHER: "/api/settings/watcher",

  CONCEPTS: "/api/concepts",
  CONCEPT_BY_ID: "/api/concepts/:id",
  CONCEPT_PENDING_BY_KEY: "/api/concepts/pending/:pending_key",
  CONCEPTS_CONFIRM: "/api/concepts/confirm",
  CONCEPTS_REJECT: "/api/concepts/reject",
  CONCEPT_WAKEUP: "/api/concepts/:id/wakeup",

  RELATIONS: "/api/relations",
  RELATION_BY_ID: "/api/relations/:id",

  GRAPH: "/api/graph",

  SEARCH: "/api/search",
} as const;

export const apiPathHelpers = {
  documentById: (id: string): string => `/api/documents/${encodeURIComponent(id)}`,
  documentAcknowledge: (id: string): string =>
    `/api/documents/${encodeURIComponent(id)}/acknowledge`,
  conceptById: (id: string): string => `/api/concepts/${encodeURIComponent(id)}`,
  conceptPendingByKey: (pendingKey: string): string =>
    `/api/concepts/pending/${encodeURIComponent(pendingKey)}`,
  conceptWakeupById: (id: string): string => `/api/concepts/${encodeURIComponent(id)}/wakeup`,
  relationById: (id: string): string => `/api/relations/${encodeURIComponent(id)}`,
} as const;
