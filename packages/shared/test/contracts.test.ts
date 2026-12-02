import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheesesError,
  ConceptFrontmatterSchema,
  DEFAULT_DOMAIN_ID,
  SPEC_VERSION,
  SourceDocumentSchema,
  UpdateConceptRequestSchema,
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
      details: [{ file: "concepts/Kafka.md", expected_sha256: "a", actual_sha256: "b" }],
      remediation: "请重载",
    });
    const env = err.toEnvelope();
    expect(ApiErrorEnvelopeSchema.safeParse(env).success).toBe(true);
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe("CONFLICT_DISK_MODIFIED");

    expect(API_PATHS.SYSTEM_STATUS).toBe("/api/system/status");
    expect(API_PATHS.LIBRARY_SCAN).toBe("/api/library/scan");
    expect(API_PATHS.CONCEPTS_CONFIRM).toBe("/api/concepts/confirm");
    expect(API_PATHS.GRAPH).toBe("/api/graph");
  });
});
