import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheesesError,
  ConceptFrontmatterSchema,
  ConceptWakeupResponseSchema,
  DEFAULT_DOMAIN_ID,
  ERROR_REGISTRY,
  ErrorCodeSchema,
  ListConceptsResponseSchema,
  SPEC_VERSION,
  SearchQuerySchema,
  SearchResponseSchema,
  SourceDocumentSchema,
  UpdateConceptRequestSchema,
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
});
