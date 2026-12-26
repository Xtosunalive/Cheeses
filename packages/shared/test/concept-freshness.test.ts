import { describe, expect, it } from "vitest";
import {
  EvidenceDriftDiffSchema,
  EvidenceFreshnessStatusSchema,
  RefreshConceptEvidenceRequestSchema,
} from "../src/index.js";

describe("v3.11 concept-freshness shared schemas (ADR-133)", () => {
  it("accepts only the three deterministic freshness states", () => {
    expect(EvidenceFreshnessStatusSchema.parse("fresh")).toBe("fresh");
    expect(EvidenceFreshnessStatusSchema.parse("source_changed")).toBe("source_changed");
    expect(EvidenceFreshnessStatusSchema.parse("source_deleted")).toBe("source_deleted");
    expect(() => EvidenceFreshnessStatusSchema.parse("stale")).toThrow();
  });

  it("validates EvidenceDriftDiffSchema strictly without unknown keys", () => {
    const valid = EvidenceDriftDiffSchema.parse({
      document_id: "doc-1",
      relative_path: "arch/concurrency.md",
      locator: "L42",
      status: "source_changed",
      stored_excerpt: "旧摘录",
      current_excerpt: "新原文",
      current_locator: "L46",
      current_content_hash: "abc123",
    });
    expect(valid.status).toBe("source_changed");
    expect(() =>
      EvidenceDriftDiffSchema.parse({
        ...valid,
        extra_field: true,
      }),
    ).toThrow();
  });

  it("validates RefreshConceptEvidenceRequestSchema with optimistic lock and required source hash", () => {
    const parsed = RefreshConceptEvidenceRequestSchema.parse({
      document_id: "doc-1",
      locator: "L42",
      new_locator: "L46",
      expected_file_sha256: "deadbeef",
      expected_source_content_hash: "src-hash-1",
    });
    expect(parsed.new_locator).toBe("L46");
    expect(parsed.expected_source_content_hash).toBe("src-hash-1");
    // Missing expected_source_content_hash must be rejected
    expect(() =>
      RefreshConceptEvidenceRequestSchema.parse({
        document_id: "doc-1",
        locator: "L42",
        expected_file_sha256: "deadbeef",
      }),
    ).toThrow();
    expect(() =>
      RefreshConceptEvidenceRequestSchema.parse({
        document_id: "doc-1",
        locator: "L42",
      }),
    ).toThrow();
  });
});
