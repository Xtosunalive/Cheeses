import type { GraphEdge, GraphNode } from "@cheeses/shared";

export const MIN_VIEW_WIDTH = 960;
export const MIN_VIEW_HEIGHT = 600;

export interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  isCenter: boolean;
}

export interface RenderedEdge {
  edge: GraphEdge;
  pathD: string;
  labelX: number;
  labelY: number;
}

export interface GraphLayout {
  viewWidth: number;
  viewHeight: number;
  nodes: PositionedNode[];
  edges: RenderedEdge[];
  isolatedDividerY: number | null;
}

export function measureNodeBox(name: string, isCenter: boolean): { width: number; height: number } {
  let visualUnits = 0;
  for (const ch of Array.from(name)) {
    visualUnits += ch.charCodeAt(0) > 127 ? 1.8 : 1;
  }
  const clampedUnits = Math.max(8, Math.min(22, visualUnits));
  const width = Math.round(clampedUnits * 8.5 + (isCenter ? 36 : 28));
  return {
    width,
    height: isCenter ? 44 : 38,
  };
}

export function truncateLabel(name: string, maxUnits: number): string {
  let units = 0;
  let out = "";
  for (const ch of Array.from(name)) {
    const w = ch.charCodeAt(0) > 127 ? 1.8 : 1;
    if (units + w > maxUnits) {
      return `${out}…`;
    }
    out += ch;
    units += w;
  }
  return out;
}

function intersectRectBorder(
  fromX: number,
  fromY: number,
  target: PositionedNode,
  padding = 6,
): { x: number; y: number } {
  const dx = fromX - target.x;
  const dy = fromY - target.y;
  if (dx === 0 && dy === 0) {
    return { x: target.x, y: target.y };
  }
  const halfW = target.width / 2 + padding;
  const halfH = target.height / 2 + padding;
  const scaleX = dx !== 0 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = dy !== 0 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY);
  return {
    x: target.x + dx * scale,
    y: target.y + dy * scale,
  };
}

export function buildRenderedEdges(
  edges: readonly GraphEdge[],
  positioned: ReadonlyMap<string, PositionedNode>,
): RenderedEdge[] {
  const pairGroups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const pairKey = [edge.source_id, edge.target_id].sort().join("::");
    const group = pairGroups.get(pairKey) ?? [];
    group.push(edge);
    pairGroups.set(pairKey, group);
  }

  return edges
    .map((edge) => {
      const src = positioned.get(edge.source_id);
      const tgt = positioned.get(edge.target_id);
      if (!src || !tgt) return null;

      const pairKey = [edge.source_id, edge.target_id].sort().join("::");
      const group = pairGroups.get(pairKey) ?? [edge];
      const groupIdx = group.findIndex((item) => item.id === edge.id);
      const curveOffset = group.length === 1 ? 0 : (groupIdx - (group.length - 1) / 2) * 44;

      const midX = (src.x + tgt.x) / 2;
      const midY = (src.y + tgt.y) / 2;
      const dx = tgt.x - src.x;
      const dy = tgt.y - src.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = -dy / dist;
      const ny = dx / dist;

      const ctrlX = midX + nx * curveOffset;
      const ctrlY = midY + ny * curveOffset;

      const start = intersectRectBorder(ctrlX, ctrlY, src, 2);
      const end = intersectRectBorder(ctrlX, ctrlY, tgt, 8);

      const labelX = 0.25 * start.x + 0.5 * ctrlX + 0.25 * end.x;
      const labelY = 0.25 * start.y + 0.5 * ctrlY + 0.25 * end.y;

      const pathD =
        curveOffset === 0
          ? `M ${start.x} ${start.y} L ${end.x} ${end.y}`
          : `M ${start.x} ${start.y} Q ${ctrlX} ${ctrlY} ${end.x} ${end.y}`;

      return { edge, pathD, labelX, labelY };
    })
    .filter((item): item is RenderedEdge => item !== null);
}
