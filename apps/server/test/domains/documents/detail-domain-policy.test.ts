import {
  type AccessPolicy,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Domain,
  type SourceDocument,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  collectDocumentConceptTags,
  resolveDocumentDetailDomainAndPolicy,
} from "../../../src/domains/documents/detail-domain-policy.js";

function makeDoc(overrides: Partial<SourceDocument> = {}): SourceDocument {
  return {
    id: "doc-1",
    relative_path: "notes/hello.md",
    title: "Hello",
    content_hash: "h1",
    acknowledged_hash: "h1",
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    ingested_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: "2026-01-01T00:00:00.000Z",
    last_scanned_at: "2026-01-01T00:00:00.000Z",
    excluded_by_blacklist: false,
    ...overrides,
  };
}

function makeConcept(overrides: Partial<Concept> = {}): Concept {
  return {
    id: "c-1",
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: "Concept 1",
    aliases: [],
    summary: "summary",
    key_points: [],
    tags: ["alpha"],
    properties: {},
    evidence: [
      {
        document_id: "doc-1",
        relative_path: "notes/hello.md",
        content_hash: "h1",
        locator: "L1",
        excerpt: "q",
      },
    ],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/c-1.md",
    ontology_version: 1,
    ...overrides,
  };
}

describe("detail-domain-policy (pure, zero DB/scan)", () => {
  it("collects trimmed tags only from active + valid concepts linked to the document", () => {
    const concepts = [
      makeConcept({ id: "c-1", tags: [" alpha ", "", "beta"] }),
      makeConcept({ id: "c-2", lifecycle: "retired", tags: ["retired-tag"] }),
      makeConcept({ id: "c-3", format_status: "invalid", tags: ["invalid-tag"] }),
      makeConcept({
        id: "c-4",
        tags: ["other-doc-tag"],
        evidence: [
          {
            document_id: "doc-2",
            relative_path: "notes/other.md",
            content_hash: "h2",
            locator: "L1",
            excerpt: "q",
          },
        ],
      }),
    ];

    expect(collectDocumentConceptTags(concepts, "doc-1")).toEqual(["alpha", "beta"]);
  });

  it("resolves domains and conservative cloud_api policy decision without DB/scan", () => {
    const domains: Domain[] = [
      {
        id: DEFAULT_DOMAIN_ID,
        name: "默认域",
        color: "sky",
        description: "",
        linked_doc_ids: [],
        linked_dir_prefixes: [],
        match_tags: [],
      },
      {
        id: "dom-notes",
        name: "笔记域",
        color: "teal",
        description: "",
        linked_doc_ids: [],
        linked_dir_prefixes: ["notes/"],
        match_tags: ["alpha"],
      },
    ];

    const accessPolicy: AccessPolicy = {
      ai_processing: {
        allowed_dir_prefixes: [],
        allowed_doc_ids: [],
      },
      mcp_exposure: {
        allowed_domain_ids: [],
      },
    };

    const result = resolveDocumentDetailDomainAndPolicy({
      document: makeDoc(),
      contentMarkdown: "# Hello\n\n#doc-tag",
      concepts: [makeConcept()],
      domains,
      accessPolicy,
      ignorePaths: [
        { source_root: "default", path_prefix: "notes/", added_at: "2026-01-01T00:00:00.000Z" },
      ],
    });

    expect(result.resolvedDomains.map((d) => d.id)).toEqual([DEFAULT_DOMAIN_ID, "dom-notes"]);
    expect(result.aiPolicyDecision.decision).toBe("deny");
    expect(result.aiPolicyDecision.reasons.length).toBeGreaterThan(0);
  });
});
