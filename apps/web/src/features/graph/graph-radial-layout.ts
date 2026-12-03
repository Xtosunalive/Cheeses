import type { GraphEdge, GraphNode } from "@cheeses/shared";
import {
  type GraphLayout,
  MIN_VIEW_HEIGHT,
  MIN_VIEW_WIDTH,
  type PositionedNode,
  buildRenderedEdges,
  measureNodeBox,
} from "./graph-geometry";

const RADIAL_CENTER_X = 410;
const RADIAL_CENTER_Y = 300;
const RADIAL_RADIUS_X = 250;
const RADIAL_RADIUS_Y = 195;

export function computeRadialCenterLayout(
  centerId: string,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphLayout {
  const centerNode = nodes.find((n) => n.id === centerId) ?? nodes[0] ?? null;
  const effectiveCenterId = centerNode?.id ?? null;

  const broaderTargets = new Set(
    edges
      .filter((e) => e.relation_type === "BROADER" && e.source_id === effectiveCenterId)
      .map((e) => e.target_id),
  );

  const neighbors = nodes
    .filter((n) => n.id !== effectiveCenterId)
    .sort((a, b) => {
      const aBroader = broaderTargets.has(a.id) ? 0 : 1;
      const bBroader = broaderTargets.has(b.id) ? 0 : 1;
      if (aBroader !== bBroader) return aBroader - bBroader;
      return a.name.localeCompare(b.name, "zh-CN");
    });

  const positioned = new Map<string, PositionedNode>();

  if (centerNode) {
    const box = measureNodeBox(centerNode.name, true);
    positioned.set(centerNode.id, {
      node: centerNode,
      x: RADIAL_CENTER_X,
      y: RADIAL_CENTER_Y,
      width: box.width,
      height: box.height,
      isCenter: true,
    });
  }

  const totalNeighbors = neighbors.length;
  neighbors.forEach((neighbor, idx) => {
    const angle = totalNeighbors === 1 ? 0 : -Math.PI / 2 + (idx * 2 * Math.PI) / totalNeighbors;
    const box = measureNodeBox(neighbor.name, false);
    positioned.set(neighbor.id, {
      node: neighbor,
      x: Math.round(RADIAL_CENTER_X + RADIAL_RADIUS_X * Math.cos(angle)),
      y: Math.round(RADIAL_CENTER_Y + RADIAL_RADIUS_Y * Math.sin(angle)),
      width: box.width,
      height: box.height,
      isCenter: false,
    });
  });

  return {
    viewWidth: MIN_VIEW_WIDTH,
    viewHeight: MIN_VIEW_HEIGHT,
    nodes: Array.from(positioned.values()),
    edges: buildRenderedEdges(edges, positioned),
    isolatedDividerY: null,
  };
}
