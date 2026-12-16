import {
  buildGraphExpansionTarget,
  resolveGraphEmphasisNodeIds,
} from "@/features/graph/useGraphViewState";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

function makeNode(id: string, name: string): GraphNode {
  return {
    id,
    name,
    aliases: [],
    summary: "s",
    key_points: [],
    properties: {},
    tags: [],
    note_path: `concepts/${id}.md`,
    evidence_count: 0,
  };
}

describe("useGraphViewState pure helpers (zero DB/scan)", () => {
  it("prioritizes farPair over component concept ids for emphasis", () => {
    expect(resolveGraphEmphasisNodeIds({ left: "a", right: "b" }, ["c", "d"])).toEqual(
      new Set(["a", "b"]),
    );
    expect(resolveGraphEmphasisNodeIds(null, ["c", "d"])).toEqual(new Set(["c", "d"]));
    expect(resolveGraphEmphasisNodeIds(null, null)).toBeNull();
  });

  it("builds expansion target for node or edge with fallback endpoint names", () => {
    const nodes = [makeNode("n1", "Alpha")];
    const edges: GraphEdge[] = [
      {
        id: "e1",
        source_id: "n1",
        target_id: "n2",
        relation_type: "supports",
        relation_display_name: "支持",
        rationale: "because",
      },
    ];

    expect(buildGraphExpansionTarget({ kind: "node", id: "n1" }, nodes, edges)).toMatchObject({
      kind: "node",
    });
    expect(buildGraphExpansionTarget({ kind: "edge", id: "e1" }, nodes, edges)).toMatchObject({
      kind: "edge",
      sourceName: "Alpha",
      targetName: "n2",
    });
  });
});
