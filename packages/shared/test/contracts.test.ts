import {
  API_PATHS,
  AddIgnorePathRequestSchema,
  ApiErrorEnvelopeSchema,
  CheesesError,
  ConceptFrontmatterSchema,
  ConceptWakeupResponseSchema,
  DEFAULT_DOMAIN_ID,
  DocumentsTreeQuerySchema,
  DocumentsTreeResponseSchema,
  ERROR_REGISTRY,
  ErrorCodeSchema,
  GetSettingsResponseSchema,
  IgnorePathEntrySchema,
  IgnorePathsResponseSchema,
  ListConceptsResponseSchema,
  OntologyFileSchema,
  RemoveIgnorePathRequestSchema,
  SPEC_VERSION,
  SearchQuerySchema,
  SearchResponseSchema,
  SourceDocumentSchema,
  SyncLogEntrySchema,
  SystemStatusResponseSchema,
  TagDefSchema,
  UpdateConceptRequestSchema,
  UpdateWatcherRequestSchema,
  WakeupSuggestionSchema,
  apiPathHelpers,
  conceptFingerprint,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("packages/shared contracts", () => {
  it("normalizes terms consistently across whitespace, case, and Unicode NFKC", () => {
    expect(normalizeTerm("  Apache   Kafka \t ")).toBe("apache kafka");
    expect(normalizeTerm("ＫＡＦＫＡ")).toBe("kafka");
    expect(normalizeTerm("  死信队列  ")).toBe("死信队列");
    expect(conceptFingerprint("  Kafka ")).toBe("concept:kafka");
    expect(conceptFingerprint("kafka")).toBe(conceptFingerprint("  Ｋａｆｋａ  "));
  });

  it("enforces SSOT on ConceptFrontmatterSchema by rejecting parent_concept_id and provenance_ids", () => {
    const base = {
      spec_version: SPEC_VERSION,
      id: "c0000001-0000-4000-8000-000000000001",
      domain_ids: [DEFAULT_DOMAIN_ID],
      name: "Apache Kafka",
      aliases: ["Kafka"],
      summary: "分布式事件流平台",
      tags: ["消息队列"],
      certification: "certified" as const,
      ontology_version: 1,
      properties: { 通信协议: "TCP" },
      evidence: [],
    };

    expect(ConceptFrontmatterSchema.safeParse(base).success).toBe(true);
    expect(
      ConceptFrontmatterSchema.safeParse({
        ...base,
        parent_concept_id: "c0000002-0000-4000-8000-000000000002",
      }).success,
    ).toBe(false);
    expect(
      ConceptFrontmatterSchema.safeParse({
        ...base,
        provenance_ids: ["p1"],
      }).success,
    ).toBe(false);
  });

  it("strictly forbids passing free_body_markdown in UpdateConceptRequestSchema", () => {
    const validPatch = {
      name: "Apache Kafka",
      summary: "高吞吐分布式消息系统",
      key_points: ["顺序写盘"],
      expected_file_sha256: "sha256:abc",
    };
    expect(UpdateConceptRequestSchema.safeParse(validPatch).success).toBe(true);

    const forbiddenPatch = {
      ...validPatch,
      free_body_markdown: "不应该允许前端传自由正文",
    };
    expect(UpdateConceptRequestSchema.safeParse(forbiddenPatch).success).toBe(false);
  });

  it("restricts SourceDocument status strictly to synced | drifted", () => {
    const doc = {
      id: "doc-1",
      relative_path: "notes/kafka.md",
      title: "Kafka",
      content_hash: "sha256:aaa",
      acknowledged_hash: "sha256:aaa",
      status: "synced",
      ingested_at: "2026-12-02T12:00:00Z",
      acknowledged_at: "2026-12-02T12:00:00Z",
    };
    expect(SourceDocumentSchema.safeParse(doc).success).toBe(true);
    expect(SourceDocumentSchema.safeParse({ ...doc, status: "drifted" }).success).toBe(true);
    expect(SourceDocumentSchema.safeParse({ ...doc, status: "removed" }).success).toBe(false);
  });

  it("serializes CheesesError into strict ApiErrorEnvelope and exposes consistent API paths", () => {
    const err = new CheesesError(409, "CONFLICT_DISK_MODIFIED", "磁盘冲突", {
      details: [{ file: "concepts/Kafka.md" }],
      conflict: { ours: "拟写入", theirs: "磁盘字节", latest_file_sha256: "b" },
      remediation: "请重载",
    });
    const env = err.toEnvelope();
    expect(ApiErrorEnvelopeSchema.safeParse(env).success).toBe(true);
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe("CONFLICT_DISK_MODIFIED");
    expect(env.error.conflict?.theirs).toBe("磁盘字节");
    expect(env.error.conflict?.latest_file_sha256).toBe("b");

    expect(API_PATHS.SYSTEM_STATUS).toBe("/api/system/status");
    expect(API_PATHS.LIBRARY_SCAN).toBe("/api/library/scan");
    expect(API_PATHS.CONCEPTS_CONFIRM).toBe("/api/concepts/confirm");
    expect(API_PATHS.GRAPH).toBe("/api/graph");
  });

  it("registers the M4 search & wakeup API paths and helpers without route drift", () => {
    expect(API_PATHS.SEARCH).toBe("/api/search");
    expect(API_PATHS.CONCEPT_WAKEUP).toBe("/api/concepts/:id/wakeup");
    expect(apiPathHelpers.conceptWakeupById("c-123")).toBe("/api/concepts/c-123/wakeup");
    expect(apiPathHelpers.conceptWakeupById("需要 编码")).toBe(
      `/api/concepts/${encodeURIComponent("需要 编码")}/wakeup`,
    );
  });

  it("keeps ERROR_REGISTRY covering every ErrorCode with 4xx/5xx statuses", () => {
    expect(Object.keys(ERROR_REGISTRY).sort()).toEqual([...ErrorCodeSchema.options].sort());
    expect(ERROR_REGISTRY.CONFLICT_DISK_MODIFIED?.status).toBe(409);
    expect(ERROR_REGISTRY.PATH_FORBIDDEN?.status).toBe(403);
    expect(ERROR_REGISTRY.PAYLOAD_TOO_LARGE?.status).toBe(413);
    expect(ERROR_REGISTRY.UNSUPPORTED_SPEC_VERSION?.status).toBe(422);
    expect(ERROR_REGISTRY.CONFIG_ERROR?.status).toBe(500);
    expect(ERROR_REGISTRY.INTERNAL_ERROR?.status).toBe(500);
    expect(ERROR_REGISTRY.NOT_FOUND?.status).toBe(404);
    expect(ERROR_REGISTRY.VALIDATION_ERROR?.status).toBe(422);
  });

  it("parses SearchQuerySchema with trimmed non-empty q and coerced limit 1-50 (default 20)", () => {
    expect(SearchQuerySchema.parse({ q: "  RFC 7519  " })).toEqual({
      q: "RFC 7519",
      limit: 20,
    });
    expect(SearchQuerySchema.parse({ q: "token", limit: "5" })).toEqual({ q: "token", limit: 5 });
    expect(SearchQuerySchema.parse({ q: "缓存", limit: 50 }).limit).toBe(50);

    expect(SearchQuerySchema.safeParse({ q: "   " }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({}).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "token", limit: 0 }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "token", limit: 51 }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "token", limit: 2.5 }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "token", limit: "abc" }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "token", extra: 1 }).success).toBe(false);
  });

  it("parses strict SearchResponseSchema concept & document hits", () => {
    const response = {
      concepts: [
        {
          id: "c0000001-0000-4000-8000-000000000001",
          name: "Apache Kafka",
          aliases: ["Kafka"],
          certification: "certified",
          summary: "分布式事件流平台",
          snippet: "…生产环境使用 Kafka…",
          match_field: "property",
          note_path: "concepts/Apache-Kafka.md",
        },
        {
          id: "p-1",
          pending_key: "死信队列",
          name: "死信队列",
          aliases: [],
          certification: "pending",
          summary: "",
          snippet: "…[[死信队列]]…",
          match_field: "name",
          note_path: "",
        },
      ],
      documents: [
        {
          id: "doc-1",
          source_root: "default",
          relative_path: "notes/kafka.md",
          title: "Kafka 实践笔记",
          snippet: "…消费组按分区并行…",
          locator: "L5",
        },
        {
          id: "doc-2",
          source_root: "ext-notes",
          relative_path: "arch/stream.md",
          title: "流式处理",
          snippet: "…顺序写盘…",
        },
      ],
    };
    expect(SearchResponseSchema.parse(response)).toEqual(response);
    expect(
      SearchResponseSchema.safeParse({
        ...response,
        concepts: [{ ...response.concepts[0], match_field: "unknown" }],
      }).success,
    ).toBe(false);
    expect(
      SearchResponseSchema.safeParse({
        concepts: [{ ...response.concepts[0], certification: "invalid" }],
        documents: [],
      }).success,
    ).toBe(false);
    expect(
      SearchResponseSchema.safeParse({
        ...response,
        documents: [{ ...response.documents[0], locator: "line 5" }],
      }).success,
    ).toBe(false);
    expect(SearchResponseSchema.safeParse({ ...response, extra: true }).success).toBe(false);
  });

  it("parses strict ConceptWakeupResponseSchema suggestions", () => {
    const response = {
      concept_id: "c0000001-0000-4000-8000-000000000001",
      name: "Apache Kafka",
      suggestions: [
        {
          document_id: "doc-9",
          source_root: "default",
          relative_path: "notes/old.md",
          title: "旧笔记",
          locator: "L20",
          excerpt: "…Kafka 集群吞吐…",
        },
      ],
    };
    expect(ConceptWakeupResponseSchema.parse(response)).toEqual(response);
    expect(
      WakeupSuggestionSchema.safeParse({ ...response.suggestions[0], locator: "5" }).success,
    ).toBe(false);
    expect(WakeupSuggestionSchema.safeParse({ ...response.suggestions[0], extra: 1 }).success).toBe(
      false,
    );
    expect(ConceptWakeupResponseSchema.safeParse({ ...response, unknown: [] }).success).toBe(false);
  });

  it("carries optional known_property_keys on ListConceptsResponseSchema for AutoComplete", () => {
    const base = {
      items: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    };
    expect(ListConceptsResponseSchema.safeParse(base).success).toBe(true);
    const withKeys = ListConceptsResponseSchema.parse({
      ...base,
      known_property_keys: ["协议", "传递位置"],
    });
    expect(withKeys.known_property_keys).toEqual(["协议", "传递位置"]);
    expect(
      ListConceptsResponseSchema.safeParse({ ...base, known_property_keys: [42] }).success,
    ).toBe(false);
  });

  // --- M5 (ADR-039) contracts: three-dimensional document state, governance config, tree & settings APIs ---

  it("parses SourceDocumentSchema with the ADR-039 orthogonal projection fields defaulted for 0.1 data", () => {
    const legacy = {
      id: "doc-1",
      relative_path: "notes/kafka.md",
      title: "Kafka",
      content_hash: "sha256:aaa",
      acknowledged_hash: "sha256:aaa",
      status: "synced",
      ingested_at: "2026-12-02T12:00:00Z",
      acknowledged_at: "2026-12-02T12:00:00Z",
    };
    const parsed = SourceDocumentSchema.parse(legacy);
    expect(parsed.source_root).toBe("default");
    expect(parsed.mount_status).toBe("mounted");
    expect(parsed.excluded_by_blacklist).toBe(false);

    const full = SourceDocumentSchema.parse({
      ...legacy,
      source_root: "ext-notes",
      mount_status: "unmounted",
      excluded_by_blacklist: true,
    });
    expect(full.source_root).toBe("ext-notes");
    expect(full.mount_status).toBe("unmounted");
    expect(full.excluded_by_blacklist).toBe(true);

    // 三维正交：黑名单位/挂载位与同步态（status）相互独立
    expect(SourceDocumentSchema.safeParse({ ...legacy, mount_status: "detached" }).success).toBe(
      false,
    );
    expect(SourceDocumentSchema.safeParse({ ...legacy, excluded_by_blacklist: 1 }).success).toBe(
      false,
    );
    expect(SourceDocumentSchema.safeParse({ ...legacy, source_root: "" }).success).toBe(false);
    expect(SourceDocumentSchema.safeParse({ ...legacy, extra: true }).success).toBe(false);
  });

  it("parses ontology.yaml with tags / source_roots / ignore_paths governance config (defaults to empty)", () => {
    const base = {
      spec_version: SPEC_VERSION,
      ontology_version: 12,
      domains: [
        {
          id: DEFAULT_DOMAIN_ID,
          name: "默认知识域",
          description: "日常个人知识空间",
          ai_accessible: false,
        },
      ],
      relation_types: [{ key: "BROADER", display_name: "属于" }],
    };
    const minimal = OntologyFileSchema.parse(base);
    expect(minimal.tags).toEqual([]);
    expect(minimal.source_roots).toEqual([]);
    expect(minimal.ignore_paths).toEqual([]);

    const full = OntologyFileSchema.parse({
      ...base,
      tags: [{ name: "鉴权", color: "cyan", description: "认证与授权相关概念" }],
      source_roots: [{ id: "ext-notes", display_name: "外部架构笔记仓", read_only: true }],
      ignore_paths: [
        {
          source_root: "default",
          path_prefix: "archive/",
          added_at: "2026-12-03T11:30:00Z",
        },
      ],
    });
    expect(full.tags).toEqual([{ name: "鉴权", color: "cyan", description: "认证与授权相关概念" }]);
    expect(full.source_roots).toEqual([
      { id: "ext-notes", display_name: "外部架构笔记仓", read_only: true },
    ]);
    expect(full.ignore_paths).toEqual([
      { source_root: "default", path_prefix: "archive/", added_at: "2026-12-03T11:30:00Z" },
    ]);

    // VAL-01 / VAL-06 基础约束
    expect(TagDefSchema.safeParse({ name: "" }).success).toBe(false);
    expect(
      IgnorePathEntrySchema.safeParse({ source_root: "default", path_prefix: "" }).success,
    ).toBe(false);
    expect(IgnorePathEntrySchema.parse({ path_prefix: "archive" }).source_root).toBe("default");
    expect(TagDefSchema.safeParse({ name: "鉴权", unknown: 1 }).success).toBe(false);
    // source_roots 缺省 read_only 兜底为 true（外部源恒只读，ADR-039）
    expect(
      OntologyFileSchema.parse({ ...base, source_roots: [{ id: "r", display_name: "外部源" }] })
        .source_roots[0]?.read_only,
    ).toBe(true);
  });

  it("returns the exact M5 SystemStatusResponse shape (last_synced_at + watcher + git_available + recent_sync_events)", () => {
    const status = {
      library_name: "my-vault",
      ontology_version: 3,
      last_synced_at: "2026-12-03T11:35:00Z",
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 2,
        drifted_docs: 1,
        concepts: 4,
        pending_concepts: 1,
        invalid_concepts: 0,
        relations: 5,
      },
      recent_sync_events: [
        {
          id: 1,
          trigger: "watcher",
          started_at: "2026-12-03T11:35:00Z",
          duration_ms: 42,
          status: "ok",
          summary: "自动同步 1 篇变动，新增待确认 1 项",
        },
      ],
      load_error: null,
    };
    expect(SystemStatusResponseSchema.parse(status)).toEqual(status);
    expect(
      SystemStatusResponseSchema.safeParse({
        ...status,
        recent_sync_events: [{ ...status.recent_sync_events[0], trigger: "cron" }],
      }).success,
    ).toBe(false);
    expect(
      SystemStatusResponseSchema.safeParse({
        ...status,
        recent_sync_events: [{ ...status.recent_sync_events[0], duration_ms: -1 }],
      }).success,
    ).toBe(false);
    expect(SystemStatusResponseSchema.safeParse({ ...status, git_available: "no" }).success).toBe(
      false,
    );
    // last_scanned_at 已于 M5 移除（strict 拒绝旧字段）
    expect(
      SystemStatusResponseSchema.safeParse({ ...status, last_scanned_at: "2026-01-01T00:00:00Z" })
        .success,
    ).toBe(false);
  });

  it("registers the M5 tree & settings API paths without route drift", () => {
    expect(API_PATHS.DOCUMENTS_TREE).toBe("/api/documents/tree");
    expect(API_PATHS.SETTINGS).toBe("/api/settings");
    expect(API_PATHS.SETTINGS_IGNORE_PATHS).toBe("/api/settings/ignore-paths");
    expect(API_PATHS.SETTINGS_WATCHER).toBe("/api/settings/watcher");
  });

  it("parses the M5 documents tree query/response contract with blacklisted node flags", () => {
    const query = DocumentsTreeQuerySchema.parse({
      source_root: "default",
      dir_path: "notes",
      drifted_only: "true",
      include_blacklisted: false,
      q: "kafka",
    });
    expect(query.drifted_only).toBe("true");
    expect(DocumentsTreeQuerySchema.safeParse({ drifted_only: "yes" }).success).toBe(false);
    expect(DocumentsTreeQuerySchema.safeParse({ extra: 1 }).success).toBe(false);

    const response = {
      tree: [
        {
          name: "archive",
          path: "archive",
          kind: "dir",
          blacklisted: true,
          children: [
            {
              name: "old.md",
              path: "archive/old.md",
              kind: "file",
              document_id: "doc-1",
              status: "synced",
              blacklisted: true,
            },
          ],
        },
      ],
      items: [
        {
          id: "doc-1",
          relative_path: "archive/old.md",
          title: "旧档",
          content_hash: "sha256:old",
          acknowledged_hash: "sha256:old",
          status: "synced",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: true,
          ingested_at: "2026-12-03T00:00:00Z",
          acknowledged_at: "2026-12-03T00:00:00Z",
          concepts_count: 0,
          pending_count: 0,
        },
      ],
      total: 1,
      drifted_count: 0,
    };
    expect(DocumentsTreeResponseSchema.parse(response)).toEqual(response);
    expect(DocumentsTreeResponseSchema.safeParse({ ...response, total: -1 }).success).toBe(false);
    expect(DocumentsTreeResponseSchema.safeParse({ ...response, drifted_count: 1.5 }).success).toBe(
      false,
    );
    expect(
      DocumentsTreeResponseSchema.safeParse({
        ...response,
        tree: [{ ...response.tree[0], kind: "symlink" }],
      }).success,
    ).toBe(false);
    expect(DocumentsTreeResponseSchema.safeParse({ ...response, extra: true }).success).toBe(false);
  });

  it("parses the M5 settings contracts (sync log, ignore paths, watcher)", () => {
    const log = {
      id: 7,
      trigger: "manual_calibrate",
      started_at: "2026-12-03T11:35:00Z",
      duration_ms: 120,
      status: "error",
      summary: "手动校准失败：真身 YAML 损坏",
    };
    expect(SyncLogEntrySchema.parse(log)).toEqual(log);
    expect(SyncLogEntrySchema.safeParse({ ...log, trigger: "timer" }).success).toBe(false);
    expect(SyncLogEntrySchema.safeParse({ ...log, id: 1.5 }).success).toBe(false);
    expect(SyncLogEntrySchema.safeParse({ ...log, status: "warn" }).success).toBe(false);

    expect(AddIgnorePathRequestSchema.parse({ path_prefix: "  archive/  " })).toEqual({
      source_root: "default",
      path_prefix: "archive/",
    });
    expect(RemoveIgnorePathRequestSchema.parse({ path_prefix: "archive" })).toEqual({
      source_root: "default",
      path_prefix: "archive",
    });
    expect(AddIgnorePathRequestSchema.safeParse({ path_prefix: "   " }).success).toBe(false);
    expect(AddIgnorePathRequestSchema.safeParse({ path_prefix: "a", extra: 1 }).success).toBe(
      false,
    );

    const paths = { ignore_paths: [{ source_root: "default", path_prefix: "archive" }] };
    expect(IgnorePathsResponseSchema.parse(paths)).toEqual(paths);
    expect(IgnorePathsResponseSchema.safeParse({ ...paths, restored_docs_count: 3 }).success).toBe(
      true,
    );
    expect(IgnorePathsResponseSchema.safeParse({ ...paths, restored_docs_count: -1 }).success).toBe(
      false,
    );
    const settings = {
      ontology_version: 9,
      ignore_paths: paths.ignore_paths,
      watcher_enabled: false,
    };
    expect(GetSettingsResponseSchema.parse(settings)).toEqual(settings);
    expect(GetSettingsResponseSchema.safeParse({ ...settings, ontology_version: 0 }).success).toBe(
      false,
    );

    expect(UpdateWatcherRequestSchema.parse({ enabled: true })).toEqual({ enabled: true });
    expect(UpdateWatcherRequestSchema.safeParse({ enabled: "true" }).success).toBe(false);
    expect(UpdateWatcherRequestSchema.safeParse({}).success).toBe(false);
  });
});
