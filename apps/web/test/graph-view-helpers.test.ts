import {
  MAX_GRAPH_ZOOM,
  MIN_GRAPH_ZOOM,
  buildGraphEdgeRenderItems,
  buildGraphNodeRenderItems,
  buildGraphViewportTransform,
  clampGraphPan,
  clampGraphZoom,
  computeGraphHighlight,
} from "@/features/graph/graph-canvas-helpers";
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

describe("graph-canvas-helpers pure calculations", () => {
  it("clamps zoom, pan bounds, and builds centered viewport transform", () => {
    expect(clampGraphZoom(Number.NaN)).toBe(1);
    expect(clampGraphZoom(0.1)).toBe(MIN_GRAPH_ZOOM);
    expect(clampGraphZoom(3)).toBe(MAX_GRAPH_ZOOM);
    expect(clampGraphPan({ x: 9999, y: -9999 }, 960, 600, 1)).toEqual({ x: 480, y: -300 });
    expect(buildGraphViewportTransform(960, 600, 1)).toBeUndefined();
    expect(buildGraphViewportTransform(960, 600, 1.3, { x: 10, y: -20 })).toBe(
      "translate(-134, -110) scale(1.3)",
    );
  });

  it("computes 1-hop highlight and node/edge render states in full-graph mode", () => {
    const n1 = makeNode("n1", "Alpha");
    const n2 = makeNode("n2", "Beta");
    const n3 = makeNode("n3", "Gamma");
    const edge: GraphEdge = {
      id: "e1",
      source_id: "n1",
      target_id: "n2",
      relation_type: "DEPENDS_ON",
      relation_display_name: "依赖",
      rationale: "because",
    };

    const highlight = computeGraphHighlight(null, "n1", null, [edge]);
    expect(highlight).not.toBeNull();
    expect(highlight?.nodeIds).toEqual(new Set(["n1", "n2"]));
    expect(highlight?.edgeIds).toEqual(new Set(["e1"]));
    expect(computeGraphHighlight("n1", "n1", null, [edge])).toBeNull();

    const edgeItems = buildGraphEdgeRenderItems({
      edges: [{ edge, pathD: "M 0 0 L 10 10", labelX: 5, labelY: 5 }],
      selectedEdgeId: null,
      selectedNodeId: "n1",
      highlight,
      externalEmphasis: null,
    });
    expect(edgeItems[0]?.emphasize).toBe(true);
    expect(edgeItems[0]?.opacity).toBe(1);
    expect(edgeItems[0]?.labelBox.width).toBe(46);

    const nodeItems = buildGraphNodeRenderItems({
      nodes: [
        { node: n1, x: 0, y: 0, width: 100, height: 38, isCenter: false },
        { node: n3, x: 200, y: 0, width: 100, height: 38, isCenter: false },
      ],
      selectedNodeId: "n1",
      highlight,
      externalEmphasis: null,
    });
    expect(nodeItems[0]?.isSelected).toBe(true);
    expect(nodeItems[0]?.opacity).toBe(1);
    expect(nodeItems[1]?.isHighlighted).toBe(false);
    expect(nodeItems[1]?.opacity).toBe(0.28);
  });
});
