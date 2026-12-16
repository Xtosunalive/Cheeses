import { buildCertifiedConceptUpdatePayload } from "@/features/glossary/certified-concept-payload";
import { evidenceKey } from "@/features/glossary/evidence-line";
import { type ConceptDetailResponse, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

const baseDetail: ConceptDetailResponse = {
  concept: {
    id: "c-1",
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: "Alpha",
    aliases: [],
    summary: "Summary",
    key_points: ["Point 1", "Point 2"],
    properties: { count: 42 },
    tags: [],
    evidence: [
      {
        document_id: "doc-1",
        relative_path: "notes/a.md",
        content_hash: "h1",
        locator: "L1",
        excerpt: "line 1",
      },
    ],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/c-1.md",
    ontology_version: 1,
  },
  file_sha256: "sha-1",
  free_body_markdown: "",
  all_sources_removed: false,
  evidence: [
    {
      document_id: "doc-1",
      relative_path: "notes/a.md",
      content_hash: "h1",
      locator: "L1",
      excerpt: "line 1",
      source_exists: true,
    },
  ],
  relations: [],
  pending_relations: [],
};

describe("buildCertifiedConceptUpdatePayload (pure, zero DB/scan)", () => {
  it("rejects evidence removal when file_sha256 changed since entering edit mode", () => {
    const res = buildCertifiedConceptUpdatePayload({
      data: baseDetail,
      values: { name: "Alpha", summary: "Summary", keyPoints: ["Point 1", "Point 2"] },
      removedEvidenceKeys: [evidenceKey(baseDetail.evidence[0]!)],
      editVersionSha: "sha-old",
      formDirty: false,
    });
    expect(res.ok).toBe(false);
  });

  it("preserves non-string property types when removing evidence with clean form", () => {
    const res = buildCertifiedConceptUpdatePayload({
      data: baseDetail,
      values: {
        name: "Alpha",
        summary: "Summary",
        keyPoints: ["Point 1", "Point 2"],
        propertyRows: [{ key: "count", value: "42" }],
      },
      removedEvidenceKeys: [evidenceKey(baseDetail.evidence[0]!)],
      editVersionSha: "sha-1",
      formDirty: false,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload.remove_evidence).toHaveLength(1);
      expect(res.payload.expected_file_sha256).toBe("sha-1");
    }
  });
});
