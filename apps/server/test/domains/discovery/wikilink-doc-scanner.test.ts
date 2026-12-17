import { type Concept, DEFAULT_DOMAIN_ID, type SourceDocument } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  type PendingBucket,
  scanDocumentWikilinks,
} from "../../../src/domains/discovery/wikilink-doc-scanner.js";
import { buildWikilinkLookupIndex } from "../../../src/domains/discovery/wikilink-lookup-index.js";

function makeDoc(): SourceDocument {
  return {
    id: "doc-1",
    relative_path: "notes/a.md",
    title: "Doc A",
    content_hash: "h1",
    acknowledged_hash: "h1",
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    ingested_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: "2026-01-01T00:00:00.000Z",
    last_scanned_at: "2026-01-01T00:00:00.000Z",
    excluded_by_blacklist: false,
  };
}

function makeConcept(id: string, name: string): Concept {
  return {
    id,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name,
    aliases: [],
    summary: `${name} summary`,
    key_points: [],
    properties: {},
    tags: [],
    evidence: [],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${id}.md`,
    ontology_version: 1,
  };
}

describe("wikilink-doc-scanner (pure, zero DB/scan)", () => {
  it("resolves certified, ambiguous, and pending wikilinks in memory", () => {
    const index = buildWikilinkLookupIndex([
      makeConcept("c1", "JWT"),
      makeConcept("c2", "Token"),
      makeConcept("c3", "Token"),
    ]);
    const pendingByKey = new Map<string, PendingBucket>();
    const result = scanDocumentWikilinks({
      doc: makeDoc(),
      wikilinks: [
        { target: "JWT", line: 1, column: 1, excerpt: "[[JWT]]", raw: "[[JWT]]" },
        { target: "Token", line: 2, column: 1, excerpt: "[[Token]]", raw: "[[Token]]" },
        { target: "NewTerm", line: 3, column: 1, excerpt: "[[NewTerm]]", raw: "[[NewTerm]]" },
      ],
      lookupIndex: index,
      decisions: [],
      pendingByKey,
    });

    expect(result.mentioned_concepts.map((m) => m.kind)).toEqual(["certified", "pending"]);
    expect(result.ambiguous_wikilinks).toHaveLength(1);
    expect(pendingByKey.get("newterm")?.evidence).toHaveLength(1);
  });
});
