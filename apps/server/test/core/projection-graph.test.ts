import { type Concept, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { resolveConceptEffectiveDomainIds } from "../../src/core/projection-concept-list.js";
import { graphProjection } from "../../src/core/projection-graph.js";

function makeConcept(id: string, name: string, tags: string[] = []): Concept {
  return {
    id,
    domain_ids: [],
    name,
    aliases: [],
    summary: "s",
    key_points: [],
    properties: {},
    tags,
    evidence: [],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${id}.md`,
    ontology_version: 1,
  };
}

describe("projection-concept-list & projection-graph (pure, zero DB/scan)", () => {
  it("resolves effective domain ids from match_tags and falls back to default", () => {
    const domains = [{ id: "dom-1", match_tags: ["Alpha"] }];
    expect(
      resolveConceptEffectiveDomainIds({ domain_ids: [], tags: [" alpha "] }, domains),
    ).toEqual(["dom-1"]);
    expect(resolveConceptEffectiveDomainIds({ domain_ids: [], tags: [] }, domains)).toEqual([
      DEFAULT_DOMAIN_ID,
    ]);
  });

  it("keeps center node first and excludes invalid concepts in graphProjection", () => {
    const c1 = makeConcept("c1", "Beta");
    const c2 = makeConcept("c2", "Alpha");
    const invalid: Concept = { ...makeConcept("c3", "Broken"), format_status: "invalid" };
    const result = graphProjection(
      {
        conceptsById: new Map([
          [
            "c1",
            {
              concept: c1,
              file_sha256: "s1",
              free_body_markdown: "",
              has_key_points_heading: false,
            },
          ],
          [
            "c2",
            {
              concept: c2,
              file_sha256: "s2",
              free_body_markdown: "",
              has_key_points_heading: false,
            },
          ],
          [
            "c3",
            {
              concept: invalid,
              file_sha256: "s3",
              free_body_markdown: "",
              has_key_points_heading: false,
            },
          ],
        ]),
        documentsById: new Map(),
        relationsById: new Map([
          [
            "r1",
            {
              id: "r1",
              source_id: "c1",
              target_id: "c2",
              relation_type: "supports",
              rationale: "because",
              evidence: [],
              assertion_origin: "explicit_human",
              certification: "certified",
              lifecycle: "active",
            },
          ],
          [
            "r2",
            {
              id: "r2",
              source_id: "c1",
              target_id: "c3",
              relation_type: "supports",
              rationale: "invalid target",
              evidence: [],
              assertion_origin: "explicit_human",
              certification: "certified",
              lifecycle: "active",
            },
          ],
        ]),
      },
      { center_id: "c1" },
    );

    expect(result.nodes.map((n) => n.id)).toEqual(["c1", "c2"]);
    expect(result.nodes[0]?.is_center).toBe(true);
    expect(result.edges.map((e) => e.id)).toEqual(["r1"]);
  });
});
