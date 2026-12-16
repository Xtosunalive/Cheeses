import { type Concept, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  buildWikilinkLookupIndex,
  resolveLookupCandidates,
} from "../../../src/domains/discovery/wikilink-lookup-index.js";

function makeConcept(overrides: Partial<Concept>): Concept {
  return {
    id: "c-1",
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: "Token",
    aliases: [],
    summary: "s",
    key_points: [],
    properties: {},
    tags: [],
    evidence: [],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/c-1.md",
    ontology_version: 1,
    ...overrides,
  };
}

describe("wikilink-lookup-index (pure, zero DB/scan)", () => {
  it("preserves homonymous concepts, prefers name over alias, and indexes line evidence", () => {
    const c1 = makeConcept({
      id: "c-1",
      name: "Token",
      aliases: ["JWT"],
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "a.md",
          content_hash: "h1",
          locator: "L12",
          excerpt: "e",
        },
      ],
    });
    const c2 = makeConcept({ id: "c-2", name: "Token", aliases: ["AuthToken"] });
    const retired = makeConcept({ id: "c-3", name: "Legacy", lifecycle: "retired" });

    const index = buildWikilinkLookupIndex([c1, c2, retired]);
    expect(resolveLookupCandidates(index, "token").map((c) => c.id)).toEqual(["c-1", "c-2"]);
    expect(resolveLookupCandidates(index, "jwt").map((c) => c.id)).toEqual(["c-1"]);
    expect(resolveLookupCandidates(index, "legacy")).toEqual([]);
    expect(index.evidenceByDocLine.get("doc-1::L12")?.map((c) => c.id)).toEqual(["c-1"]);
  });
});
