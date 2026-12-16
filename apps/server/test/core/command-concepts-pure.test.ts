import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  buildNewConceptFrontmatter,
  collectNewRejectionDecisions,
} from "../../src/core/command-concept-lifecycle.js";

describe("command-concept-lifecycle pure helpers (zero DB/scan)", () => {
  it("builds trimmed concept frontmatter with optional type", () => {
    const fm = buildNewConceptFrontmatter({
      id: "c-1",
      domainIds: [DEFAULT_DOMAIN_ID],
      name: "  My Concept  ",
      type: "  pattern ",
      aliases: [" A ", "", "B"],
      summary: " summary ",
      tags: [" t1 ", ""],
      ontologyVersion: 3,
      evidence: [],
    });
    expect(fm.name).toBe("My Concept");
    expect(fm.type).toBe("pattern");
    expect(fm.aliases).toEqual(["A", "B"]);
    expect(fm.tags).toEqual(["t1"]);
    expect(fm.ontology_version).toBe(3);
  });

  it("deduplicates rejection decisions by document_id and content_hash", () => {
    const first = collectNewRejectionDecisions({
      pendingName: "Foo",
      evidence: [
        {
          document_id: "d1",
          relative_path: "a.md",
          content_hash: "h1",
          locator: "L1",
          excerpt: "e",
        },
        {
          document_id: "d1",
          relative_path: "a.md",
          content_hash: "h1",
          locator: "L1",
          excerpt: "e",
        },
        {
          document_id: "d2",
          relative_path: "b.md",
          content_hash: "h2",
          locator: "L1",
          excerpt: "e",
        },
      ],
      existingDecisions: [],
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(first.added).toHaveLength(2);

    const second = collectNewRejectionDecisions({
      pendingName: "Foo",
      evidence: [
        {
          document_id: "d1",
          relative_path: "a.md",
          content_hash: "h1",
          locator: "L1",
          excerpt: "e",
        },
      ],
      existingDecisions: first.nextDecisions,
      now: "2026-01-02T00:00:00.000Z",
    });
    expect(second.added).toHaveLength(0);
    expect(second.nextDecisions).toHaveLength(2);
  });
});
