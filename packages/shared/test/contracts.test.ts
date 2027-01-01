import {
  AI_CONSUMER_AUTH_CONTEXT,
  AI_MODEL_ENV_KEYS,
  API_PATHS,
  AccessPolicySchema,
  AddIgnorePathRequestSchema,
  AiAuditLogSchema,
  AiPolicyDecisionSchema,
  AiRunSchema,
  AiRunStatusSchema,
  AiStatusResponseSchema,
  ApiErrorEnvelopeSchema,
  AuditLogsQuerySchema,
  CheesesError,
  ConceptFrontmatterSchema,
  ConceptGroupSchema,
  CreateDomainRequestSchema,
  CreatePiiItemRequestSchema,
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_DOMAIN_ID,
  DOMAIN_COLORS,
  DecisionEntrySchema,
  DeletePiiItemRequestSchema,
  DocumentDetailResponseSchema,
  DocumentResolvedDomainSchema,
  DocumentsTreeQuerySchema,
  DocumentsTreeResponseSchema,
  DomainSchema,
  ERROR_REGISTRY,
  ErrorCodeSchema,
  GetAccessPolicyResponseSchema,
  GetSettingsResponseSchema,
  IgnorePathEntrySchema,
  IgnorePathsResponseSchema,
  LOCAL_OWNER_AUTH_CONTEXT,
  ListConceptsQuerySchema,
  ListConceptsResponseSchema,
  LocalSecurityFileSchema,
  MCP_TOOL_NAMES,
  MCP_TOOL_NAME_SET,
  McpMemoryEvidenceCardSchema,
  McpSearchMemoryInputSchema,
  McpSearchMemoryOutputSchema,
  OntologyFileSchema,
  PendingConceptOriginSchema,
  PiiConfigSchema,
  PiiCustomItemSchema,
  RelationTypeDefSchema,
  RemoveIgnorePathRequestSchema,
  SPEC_VERSION,
  SearchQuerySchema,
  SearchResponseSchema,
  SecuritySettingsResponseSchema,
  SourceDocumentSchema,
  SyncLogEntrySchema,
  SystemStatusResponseSchema,
  TagDefSchema,
  TestAiModelRequestSchema,
  UpdateAccessPolicyRequestSchema,
  UpdateAccessPolicyResponseSchema,
  UpdateAuditRetentionRequestSchema,
  UpdateConceptRequestSchema,
  UpdateDomainRequestSchema,
  UpdatePiiItemRequestSchema,
  UpdatePiiSettingsRequestSchema,
  UpdateWatcherRequestSchema,
  acyclicRelationTypeKeys,
  apiPathHelpers,
  assertWriteRole,
  conceptFingerprint,
  createDefaultLocalSecurityFile,
  isAcyclicRelationType,
  isAiCandidateRelationType,
  maskBearerToken,
  normalizeTerm,
  readAiTimeoutMs,
  relationFingerprint,
  resolveAiModelSlotFromEnv,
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

  it("registers the M4 search API path without route drift", () => {
    expect(API_PATHS.SEARCH).toBe("/api/search");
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

  it("carries optional known_property_keys on ListConceptsResponseSchema for AutoComplete", () => {
    const base = {
      items: [],
      groups: [],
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

  // --- M12（ADR-068 ②⑩）契约：groups 必有（3 分组视角，flat 退役）+ 组可选 jump 判别联合 ---

  it("requires groups on ListConceptsResponseSchema and rejects retired group_by=flat (M12)", () => {
    const base = {
      items: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    };
    // groups 必有：缺省即拒。
    expect(ListConceptsResponseSchema.safeParse(base).success).toBe(false);
    expect(ListConceptsResponseSchema.safeParse({ ...base, groups: [] }).success).toBe(true);
    // flat 退役：查询枚举只收 3 分组视角，缺省回落 domain。
    expect(ListConceptsQuerySchema.safeParse({}).success).toBe(true);
    expect(ListConceptsQuerySchema.parse({}).group_by).toBe("domain");
    expect(ListConceptsQuerySchema.safeParse({ group_by: "flat" }).success).toBe(false);
    expect(ListConceptsQuerySchema.safeParse({ group_by: "dir" }).success).toBe(true);
  });

  it("parses optional ConceptGroupJump discriminated union on ConceptGroupSchema (M12)", () => {
    const groupBase = { key: "g", label: "组", count: 1, items: [] };
    // 无 jump：特殊组（未归域 / 独立概念）与解析失败场景的字段缺省形态。
    expect(ConceptGroupSchema.safeParse(groupBase).success).toBe(true);
    // 三类合法 jump。
    expect(
      ConceptGroupSchema.safeParse({
        ...groupBase,
        jump: { kind: "domain", domain_id: "d-1" },
      }).success,
    ).toBe(true);
    expect(
      ConceptGroupSchema.safeParse({ ...groupBase, jump: { kind: "dir", dir_prefix: "" } }).success,
    ).toBe(true);
    expect(
      ConceptGroupSchema.safeParse({
        ...groupBase,
        jump: { kind: "file", doc_id: "doc-1" },
      }).success,
    ).toBe(true);
    // 非法 kind / 多余字段 / 空 domain_id 一律拒。
    expect(ConceptGroupSchema.safeParse({ ...groupBase, jump: { kind: "flat" } }).success).toBe(
      false,
    );
    expect(
      ConceptGroupSchema.safeParse({
        ...groupBase,
        jump: { kind: "domain", domain_id: "d-1", extra: 1 },
      }).success,
    ).toBe(false);
    expect(
      ConceptGroupSchema.safeParse({ ...groupBase, jump: { kind: "domain", domain_id: "" } })
        .success,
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

  // --- v1.0 M8 contracts (ADR-049/050/051): zones, PII, AI proposals, MCP whitelist ---

  it("parses DomainSchema with 6-color enum, legacy blue/purple mapping, and growth fields defaulted", () => {
    const legacy = DomainSchema.parse({
      id: "d-legacy",
      name: "旧域",
      ai_accessible: true,
      color: "blue",
    });
    expect(legacy.color).toBe("sky");
    expect(legacy.match_tags).toEqual([]);
    expect(legacy.linked_doc_ids).toEqual([]);
    expect(legacy.linked_dir_prefixes).toEqual([]);

    expect(DomainSchema.parse({ id: "d-2", name: "紫域", color: "purple" }).color).toBe("violet");
    expect(DomainSchema.parse({ id: "d-3", name: "缺省域" }).color).toBe("sky");
    expect(DomainSchema.safeParse({ id: "d-4", name: "坏色域", color: "cyan" }).success).toBe(
      false,
    );
    expect(DomainSchema.safeParse({ id: "d-5", name: "多余域", unknown: 1 }).success).toBe(false);
    expect(DOMAIN_COLORS).toEqual(["sky", "violet", "pink", "orange", "teal", "amber"]);
  });

  it("widens RelationTypeDef.key to the custom key pattern with acyclic/ai_candidate defaults", () => {
    expect(RelationTypeDefSchema.parse({ key: "CAUSES", display_name: "导致" })).toEqual({
      key: "CAUSES",
      display_name: "导致",
      acyclic: false,
      ai_candidate: true,
    });
    expect(
      RelationTypeDefSchema.safeParse({ key: "lower_case", display_name: "小写" }).success,
    ).toBe(false);
    expect(RelationTypeDefSchema.safeParse({ key: "A", display_name: "过短" }).success).toBe(false);
    expect(
      RelationTypeDefSchema.safeParse({ key: "HAS-_dash", display_name: "连字符" }).success,
    ).toBe(false);
    // BROADER 恒受控（即使 defs 显式写 false）；ai_candidate 缺省放行
    expect(isAcyclicRelationType("BROADER", [])).toBe(true);
    expect(isAcyclicRelationType("BROADER", [{ key: "BROADER", acyclic: false }])).toBe(true);
    expect(isAcyclicRelationType("CAUSES", [{ key: "CAUSES", acyclic: true }])).toBe(true);
    expect(isAiCandidateRelationType("CAUSES", [])).toBe(true);
    expect(isAiCandidateRelationType("LEGACY", [{ key: "LEGACY", ai_candidate: false }])).toBe(
      false,
    );
    expect(acyclicRelationTypeKeys([]).has("BROADER")).toBe(true);
  });

  it("supports decisions.yaml concept/relation rejection fingerprints (kind omitted defaults to concept)", () => {
    const conceptEntry = DecisionEntrySchema.parse({
      fingerprint: "concept:kafka",
      document_id: "doc-1",
      document_hash: "sha256:1",
      rejected_at: "2026-12-01T00:00:00.000Z",
    });
    expect(conceptEntry.kind).toBe("concept");

    const relationEntry = DecisionEntrySchema.parse({
      kind: "relation",
      fingerprint: "relation:kafka|DEPENDS_ON|死信队列",
      rejected_at: "2026-12-01T00:00:00.000Z",
    });
    expect(relationEntry.kind).toBe("relation");
    expect(relationEntry.document_id).toBeUndefined();

    expect(relationFingerprint("  Apache   Kafka ", "DEPENDS_ON", "ＤＬＱ")).toBe(
      `relation:apache kafka|DEPENDS_ON|${normalizeTerm("ＤＬＱ")}`,
    );
  });

  it("parses the strict local-security.json schema with first-boot defaults and token masking", () => {
    const token = "a".repeat(64);
    const file = createDefaultLocalSecurityFile(token);
    expect(LocalSecurityFileSchema.parse(file)).toEqual(file);
    expect(LocalSecurityFileSchema.safeParse({ ...file, audit_retention_days: 0 }).success).toBe(
      false,
    );
    expect(LocalSecurityFileSchema.safeParse({ ...file, audit_retention_days: 3651 }).success).toBe(
      false,
    );
    expect(LocalSecurityFileSchema.safeParse({ ...file, mcp_bearer_token: "short" }).success).toBe(
      false,
    );
    expect(LocalSecurityFileSchema.safeParse({ ...file, extra: true }).success).toBe(false);
    expect(PiiConfigSchema.safeParse({ ...file.pii, mode: "unknown_mode" }).success).toBe(false);
    expect(
      PiiCustomItemSchema.safeParse({
        id: "pii-item-1",
        name: "姓名",
        match_type: "sha256",
        pattern: "x",
        placeholder: "[X]",
        enabled: true,
      }).success,
    ).toBe(false);
    expect(maskBearerToken(token)).toBe(`aaaa••••••••••••${token.slice(-4)}`);
  });

  it("resolves AI model slots from env records with timeout default 60000 (pure, zero I/O)", () => {
    const env = {
      CHEESES_AI_CHAT_BASE_URL: "http://127.0.0.1:11434",
      CHEESES_AI_CHAT_MODEL: "qwen2.5:14b",
      CHEESES_AI_CHAT_API_KEY_VAR: "LOCAL_KEY",
      LOCAL_KEY: "secret-value",
      CHEESES_AI_TIMEOUT_MS: "30000",
    };
    expect(resolveAiModelSlotFromEnv("chat", env)).toEqual({
      task: "chat",
      base_url: "http://127.0.0.1:11434",
      model: "qwen2.5:14b",
      api_key_var: "LOCAL_KEY",
      api_key_configured: true,
      enabled: true,
    });
    expect(resolveAiModelSlotFromEnv("chat", {}).enabled).toBe(false);
    expect(resolveAiModelSlotFromEnv("chat", {}).api_key_configured).toBe(false);
    expect(readAiTimeoutMs(env)).toBe(30000);
    expect(readAiTimeoutMs({})).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(readAiTimeoutMs({ CHEESES_AI_TIMEOUT_MS: "abc" })).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(Object.keys(AI_MODEL_ENV_KEYS.chat).sort()).toEqual([
      "api_key_var",
      "base_url",
      "model",
    ]);
  });

  it("falls back conservatively to CHEESES_AI_SUMMARY_* then CHEESES_AI_DISCOVERY_* when CHEESES_AI_CHAT_* is unset", () => {
    const withBoth = {
      CHEESES_AI_SUMMARY_BASE_URL: "https://summary.example.com/v1",
      CHEESES_AI_SUMMARY_MODEL: "gpt-4o-mini",
      CHEESES_AI_SUMMARY_API_KEY_VAR: "SUM_KEY",
      SUM_KEY: "sum-secret",
      CHEESES_AI_DISCOVERY_BASE_URL: "https://discovery.example.com/v1",
      CHEESES_AI_DISCOVERY_MODEL: "qwen-plus",
    };
    expect(resolveAiModelSlotFromEnv("chat", withBoth)).toEqual({
      task: "chat",
      base_url: "https://summary.example.com/v1",
      model: "gpt-4o-mini",
      api_key_var: "SUM_KEY",
      api_key_configured: true,
      enabled: true,
    });

    const discoveryOnly = {
      CHEESES_AI_DISCOVERY_BASE_URL: "https://discovery.example.com/v1",
      CHEESES_AI_DISCOVERY_MODEL: "qwen-plus",
      CHEESES_AI_DISCOVERY_API_KEY_VAR: "DISC_KEY",
      DISC_KEY: "disc-secret",
    };
    expect(resolveAiModelSlotFromEnv("chat", discoveryOnly)).toEqual({
      task: "chat",
      base_url: "https://discovery.example.com/v1",
      model: "qwen-plus",
      api_key_var: "DISC_KEY",
      api_key_configured: true,
      enabled: true,
    });

    expect(resolveAiModelSlotFromEnv("embedding", discoveryOnly).enabled).toBe(false);
  });

  it("locks the MCP readonly whitelist to exactly the 10 tools (0 write tools, no ask_question)", () => {
    expect([...MCP_TOOL_NAME_SET]).toHaveLength(10);
    expect(MCP_TOOL_NAME_SET.has("ask_question")).toBe(false);
    expect(MCP_TOOL_NAMES).toEqual([
      "check_readiness",
      "check_answerable",
      "search_concepts",
      "get_concept",
      "get_concept_relations",
      "get_concept_evidence",
      "get_source_excerpt",
      "search_passages",
      "get_passage_context",
      "search_memory",
    ]);

    const parsedInput = McpSearchMemoryInputSchema.parse({ query: " Kafka 积压 " });
    expect(parsedInput).toEqual({ query: "Kafka 积压", limit: 10 });
    expect(McpSearchMemoryInputSchema.safeParse({ query: "   " }).success).toBe(false);
    expect(McpSearchMemoryInputSchema.safeParse({ query: "Kafka", limit: 21 }).success).toBe(false);

    const baseCard = {
      document_id: "doc-1",
      relative_path: "notes/kafka.md",
      locator: "L3",
      start_line: 3,
      end_line: 3,
      excerpt: "Kafka 消费组积压处理记录",
      truncated: false,
      freshness: "fresh" as const,
      retrieval_status: "exact" as const,
      degraded_reason: null,
      content_trust: "untrusted_source_excerpt" as const,
      source_type: "user_note" as const,
    };
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "concept",
        concept_id: "c-kafka",
        concept_name: "Kafka",
      }).success,
    ).toBe(true);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: "c-kafka",
        concept_name: "Kafka",
      }).success,
    ).toBe(true);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: null,
        concept_name: null,
      }).success,
    ).toBe(true);
    // 严格拒绝：concept 路双 null、缺字段、单边 null、空串占位、降级状态不一致
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "concept",
        concept_id: null,
        concept_name: null,
      }).success,
    ).toBe(false);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: "c-kafka",
      }).success,
    ).toBe(false);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: "c-kafka",
        concept_name: null,
      }).success,
    ).toBe(false);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: "",
        concept_name: "Kafka",
      }).success,
    ).toBe(false);
    expect(
      McpMemoryEvidenceCardSchema.safeParse({
        ...baseCard,
        recall_route: "passage",
        concept_id: null,
        concept_name: null,
        retrieval_status: "degraded",
        degraded_reason: null,
      }).success,
    ).toBe(false);
    expect(
      McpSearchMemoryOutputSchema.safeParse({
        items: [],
        total: 0,
        truncated: false,
        retrieval_status: "degraded",
        degraded_reason: "embedding_not_configured",
        route_statuses: [
          { recall_route: "concept", retrieval_status: "exact", degraded_reason: null },
          {
            recall_route: "passage",
            retrieval_status: "degraded",
            degraded_reason: "embedding_not_configured",
          },
        ],
        content_trust: "untrusted_source_excerpt",
        source_type: "user_note",
        correlation_id: "corr-1",
      }).success,
    ).toBe(true);
  });

  it("registers the M8 API paths and guards the write gate with assertWriteRole", () => {
    expect(API_PATHS.DOMAINS).toBe("/api/domains");
    expect(API_PATHS.DOMAIN_BY_ID).toBe("/api/domains/:id");
    expect(API_PATHS.AI_STATUS).toBe("/api/ai/status");
    expect(API_PATHS.AI_MODELS_TEST).toBe("/api/ai/models/test");
    expect(API_PATHS.SETTINGS_SECURITY).toBe("/api/settings/security");
    expect(API_PATHS.SETTINGS_PII).toBe("/api/settings/pii");
    expect(API_PATHS.SETTINGS_PII_ITEMS).toBe("/api/settings/pii/items");
    expect(API_PATHS.SETTINGS_AUDIT_RETENTION).toBe("/api/settings/audit-retention");
    expect(API_PATHS.AUDIT_LOGS).toBe("/api/audit/logs");
    expect(apiPathHelpers.domainById("d 1")).toBe("/api/domains/d%201");

    assertWriteRole(LOCAL_OWNER_AUTH_CONTEXT);
    expect(() => assertWriteRole(AI_CONSUMER_AUTH_CONTEXT)).toThrowError(CheesesError);
    expect(AI_CONSUMER_AUTH_CONTEXT.kind).toBe("ai_consumer");
  });

  it("parses the M8 zone CRUD, PII settings, model test and audit log contracts strictly", () => {
    const domainReq = CreateDomainRequestSchema.parse({
      name: "  工程笔记 ",
      match_tags: ["架构"],
      linked_concept_ids: ["c-1"],
    });
    expect(domainReq.name).toBe("工程笔记");
    expect(domainReq.linked_concept_ids).toEqual(["c-1"]);
    expect(CreateDomainRequestSchema.safeParse({ name: "" }).success).toBe(false);
    expect(CreateDomainRequestSchema.safeParse({ name: "域", unknown_field: 1 }).success).toBe(
      false,
    );
    expect(UpdateDomainRequestSchema.safeParse({}).success).toBe(true);

    const piiReq = CreatePiiItemRequestSchema.parse({
      name: "真实姓名",
      match_type: "exact",
      pattern: "示例姓名",
      placeholder: "[REDACTED_NAME]",
    });
    expect(piiReq.enabled).toBe(true);
    expect(
      CreatePiiItemRequestSchema.safeParse({
        name: "x",
        match_type: "exact",
        pattern: "",
        placeholder: "[X]",
      }).success,
    ).toBe(false);
    expect(UpdatePiiItemRequestSchema.safeParse({ id: "pii-item-1" }).success).toBe(true);
    expect(DeletePiiItemRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateAuditRetentionRequestSchema.safeParse({ audit_retention_days: 90 }).success).toBe(
      true,
    );
    expect(
      UpdateAuditRetentionRequestSchema.safeParse({ audit_retention_days: 4000 }).success,
    ).toBe(false);

    const piiPatch = UpdatePiiSettingsRequestSchema.parse({
      enabled_for_cloud: false,
      builtin_categories: { cn_phone: false },
      allowlist_add: ["demo@example.com", "demo@example.com"],
    });
    expect(piiPatch.builtin_categories).toEqual({ cn_phone: false });
    expect(piiPatch.allowlist_add).toEqual(["demo@example.com", "demo@example.com"]);
    // 空白项在 Schema 层即被拒（服务端去重语义归实现）
    expect(UpdatePiiSettingsRequestSchema.safeParse({ allowlist_remove: ["  "] }).success).toBe(
      false,
    );
    expect(UpdatePiiSettingsRequestSchema.parse({}).enabled_for_cloud).toBeUndefined();
    expect(
      UpdatePiiSettingsRequestSchema.safeParse({ builtin_categories: { other: true } }).success,
    ).toBe(false);

    expect(TestAiModelRequestSchema.safeParse({ task: "chat" }).success).toBe(true);
    expect(TestAiModelRequestSchema.safeParse({ task: "translation" }).success).toBe(false);
    expect(
      AiStatusResponseSchema.safeParse({
        models: [],
        last_run: null,
        pending_delta_docs_count: 0,
      }).success,
    ).toBe(true);

    const auditQuery = AuditLogsQuerySchema.parse({ limit: "25", category: "mcp_query" });
    expect(auditQuery).toEqual({ limit: 25, category: "mcp_query" });
    expect(AuditLogsQuerySchema.parse({})).toEqual({ limit: 50, category: "all" });
    expect(AuditLogsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(AuditLogsQuerySchema.safeParse({ category: "nope" }).success).toBe(false);
    expect(
      SecuritySettingsResponseSchema.safeParse({
        pii: createDefaultLocalSecurityFile("b".repeat(64)).pii,
        audit_retention_days: 90,
        mcp_token_masked: "bbbb••••••••••••bbbb",
      }).success,
    ).toBe(true);
  });

  it("types the v1.0 AI proposal entities per contract 06 §5.2 (json columns as parsed forms)", () => {
    const run = AiRunSchema.parse({
      run_id: "run-1",
      idempotency_key: "idem-1",
      task_type: "chat",
      status: "running",
      started_at: "2026-12-03T00:00:00.000Z",
    });
    expect(AiRunSchema.safeParse({ ...run, status: "unknown" }).success).toBe(false);
    expect(AiRunStatusSchema.options).toEqual([
      "running",
      "completed",
      "failed",
      "blocked_auth",
      "skipped_pii",
    ]);

    const audit = AiAuditLogSchema.parse({
      id: 1,
      category: "llm_call",
      operation: "discovery",
      actor: "LocalOwner",
      status: "ok",
      created_at: "2026-12-03T00:00:00.000Z",
    });
    expect(audit.provider).toBe("");
    expect(audit.ref_ids).toEqual([]);
    expect(audit.input_tokens).toBeNull();
    expect(AiAuditLogSchema.safeParse({ ...audit, actor: "ai_consumer" }).success).toBe(false);
    expect(PendingConceptOriginSchema.options).toEqual([
      "wikilink",
      "llm_discovery",
      "manual_selection",
    ]);
  });

  // --- v1.3（ADR-073）契约：独立访问策略、Domain 纯语义化、文档域明细与单次确认 ---

  it("parses AccessPolicySchema with Fail-Closed empty defaults and strict sub-blocks (v1.3)", () => {
    // 全空缺省：Fail-Closed 默认值由内层 schema 补齐。
    expect(AccessPolicySchema.parse({})).toEqual({
      mcp_exposure: { allowed_domain_ids: [] },
    });
    const full = AccessPolicySchema.parse({
      mcp_exposure: { allowed_domain_ids: ["d-custom-1"] },
    });
    expect(full.mcp_exposure.allowed_domain_ids).toEqual(["d-custom-1"]);
    // strict：多余字段 / 已退役 ai_processing / 非法子块一律拒。
    expect(AccessPolicySchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(
      AccessPolicySchema.safeParse({ ai_processing: { allowed_dir_prefixes: ["面试/"] } }).success,
    ).toBe(false);
    expect(
      AccessPolicySchema.safeParse({ mcp_exposure: { allowed_domain_ids: [1] } }).success,
    ).toBe(false);
  });

  it("keeps OntologyFileSchema.access_policy optional so legacy files stay a migration signal (v1.3)", () => {
    const legacyBase = {
      spec_version: SPEC_VERSION,
      ontology_version: 18,
      domains: [
        {
          id: DEFAULT_DOMAIN_ID,
          name: "默认知识域",
          // 旧库遗留 ai_accessible：只读兼容解析，不再注入默认值。
          ai_accessible: true,
          color: "sky",
        },
      ],
      relation_types: [{ key: "BROADER", display_name: "属于" }],
    };
    // 旧库无 access_policy：解析成功且 access_policy 保持 undefined（迁移信号不丢失）。
    const legacy = OntologyFileSchema.parse(legacyBase);
    expect(legacy.access_policy).toBeUndefined();
    // 旧库遗留 ai_accessible 完整透传（服务端据此保守派生，绝不放大默认域/标签域）。
    expect(legacy.domains[0]?.ai_accessible).toBe(true);
    // 新版带 access_policy：解析成功且子块缺省补齐 Fail-Closed 空值。
    const modern = OntologyFileSchema.parse({
      ...legacyBase,
      domains: [{ id: DEFAULT_DOMAIN_ID, name: "默认知识域", color: "sky" }],
      access_policy: {
        mcp_exposure: { allowed_domain_ids: ["d-custom-1"] },
      },
    });
    expect(modern.access_policy?.mcp_exposure.allowed_domain_ids).toEqual(["d-custom-1"]);
    // 新域解析不再产出 ai_accessible 默认值。
    expect("ai_accessible" in (modern.domains[0] ?? {})).toBe(false);
    expect(DomainSchema.safeParse({ ...legacyBase.domains[0], ai_accessible: "yes" }).success).toBe(
      false,
    );
  });

  it("rejects ai_accessible on domain write requests after v1.3 decoupling (zero compat layer)", () => {
    expect(
      CreateDomainRequestSchema.safeParse({ name: "工程笔记", ai_accessible: true }).success,
    ).toBe(false);
    expect(UpdateDomainRequestSchema.safeParse({ ai_accessible: false }).success).toBe(false);
    // 纯语义字段照常可写。
    expect(UpdateDomainRequestSchema.safeParse({ match_tags: ["架构"] }).success).toBe(true);
  });

  it("extends DocumentDetailResponseSchema with resolved_domains[] and ai_policy_decision (v1.3)", () => {
    const resolvedDomain = {
      id: "d-custom-1",
      name: "工程笔记",
      color: "sky",
      is_default: false,
      reasons: [
        { kind: "linked_doc", detail: "手工挂载" },
        { kind: "source_tag", detail: "#架构" },
      ],
    };
    const policyDecision = {
      decision: "confirm",
      reasons: ["文档不在语义编译允许范围内"],
    };
    const detail = {
      document: {
        id: "doc-1",
        relative_path: "工程/kafka.md",
        title: "Kafka",
        content_hash: "sha256:a",
        acknowledged_hash: "sha256:a",
        status: "synced",
        source_root: "default",
        mount_status: "mounted",
        excluded_by_blacklist: false,
        ingested_at: "2026-12-05T00:00:00Z",
        acknowledged_at: "2026-12-05T00:00:00Z",
      },
      content_markdown: "# Kafka",
      wikilinks: [],
      mentioned_concepts: [],
      resolved_domains: [resolvedDomain],
      ai_policy_decision: policyDecision,
    };
    expect(DocumentDetailResponseSchema.parse(detail)).toEqual(detail);
    // 默认域兜底条目同样合法（reasons 至少 1 条）。
    expect(
      DocumentResolvedDomainSchema.safeParse({
        id: DEFAULT_DOMAIN_ID,
        name: "默认知识域",
        color: "sky",
        is_default: true,
        reasons: [{ kind: "concept_ref", detail: "限界上下文" }],
      }).success,
    ).toBe(true);
    // 非法 kind / 空 reasons / 非法 decision 一律拒。
    expect(
      DocumentResolvedDomainSchema.safeParse({
        ...resolvedDomain,
        reasons: [{ kind: "guess", detail: "x" }],
      }).success,
    ).toBe(false);
    expect(DocumentResolvedDomainSchema.safeParse({ ...resolvedDomain, reasons: [] }).success).toBe(
      false,
    );
    expect(AiPolicyDecisionSchema.safeParse({ decision: "maybe", reasons: [] }).success).toBe(
      false,
    );
    // v1.3 前字段必填：缺 resolved_domains / ai_policy_decision 即拒。
    expect(
      DocumentDetailResponseSchema.safeParse({
        ...detail,
        resolved_domains: undefined,
      }).success,
    ).toBe(false);
  });

  it("registers GET/PATCH /api/settings/access-policy contracts and the API path (v1.3)", () => {
    expect(API_PATHS.SETTINGS_ACCESS_POLICY).toBe("/api/settings/access-policy");

    const getStatus = {
      access_policy: {
        mcp_exposure: { allowed_domain_ids: ["d-custom-1"] },
      },
      migrated_from_legacy: true,
      ontology_version: 18,
    };
    expect(GetAccessPolicyResponseSchema.parse(getStatus)).toEqual(getStatus);
    expect(
      GetAccessPolicyResponseSchema.safeParse({ ...getStatus, migrated_from_legacy: "yes" })
        .success,
    ).toBe(false);

    // PATCH 部分更新：两个子块均可独立缺省；条目 trim 由 schema 完成；v3.10 ADR-132 拒绝已废止的 ai_processing 写入。
    const patch = UpdateAccessPolicyRequestSchema.parse({
      passage_exposure: { allowed_dir_prefixes: ["  工程/  "] },
    });
    expect(patch.passage_exposure?.allowed_dir_prefixes).toEqual(["工程/"]);
    expect(patch.mcp_exposure).toBeUndefined();
    expect(UpdateAccessPolicyRequestSchema.safeParse({}).success).toBe(true);
    expect(
      UpdateAccessPolicyRequestSchema.safeParse({
        ai_processing: { allowed_dir_prefixes: ["notes"] },
      }).success,
    ).toBe(false);
    expect(
      UpdateAccessPolicyRequestSchema.safeParse({ mcp_exposure: { allowed_domain_ids: [""] } })
        .success,
    ).toBe(false);
    expect(UpdateAccessPolicyRequestSchema.safeParse({ unknown_block: {} }).success).toBe(false);

    const patchResp = {
      access_policy: AccessPolicySchema.parse({
        mcp_exposure: { allowed_domain_ids: [] },
      }),
      ontology_version: 19,
    };
    expect(UpdateAccessPolicyResponseSchema.parse(patchResp)).toEqual(patchResp);
  });

  it("keeps AI_CONSENT_REQUIRED in the error registry (v1.3)", () => {
    // 错误码全量覆盖：新增 AI_CONSENT_REQUIRED（403）后注册表仍与枚举严格对齐。
    expect(ErrorCodeSchema.options).toContain("AI_CONSENT_REQUIRED");
    expect(Object.keys(ERROR_REGISTRY).sort()).toEqual([...ErrorCodeSchema.options].sort());
    expect(ERROR_REGISTRY.AI_CONSENT_REQUIRED?.status).toBe(403);
    expect(ERROR_REGISTRY.AI_CONSENT_REQUIRED?.userMessage).not.toContain("access_policy");
    expect(ERROR_REGISTRY.AI_SCOPE_FORBIDDEN?.status).toBe(403);
  });
});
