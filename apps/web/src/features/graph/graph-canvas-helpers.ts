import { annotateDuplicateConceptNames } from "@/lib/concept-identity";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { type PositionedNode, type RenderedEdge, truncateLabel } from "./graph-geometry";

export const MIN_GRAPH_ZOOM = 0.6;
export const MAX_GRAPH_ZOOM = 1.6;
export const GRAPH_ZOOM_STEP = 0.15;

export interface GraphPanOffset {
  x: number;
  y: number;
}

export interface GraphHighlightSet {
  nodeIds: ReadonlySet<string>;
  edgeIds: ReadonlySet<string>;
}

export interface GraphEdgeRenderItem {
  edge: GraphEdge;
  pathD: string;
  labelX: number;
  labelY: number;
  labelBox: { x: number; y: number; width: number; height: number };
  isSelected: boolean;
  isHighlighted: boolean;
  emphasize: boolean;
  opacity: number;
}

export interface GraphNodeRenderItem {
  item: PositionedNode;
  isSelected: boolean;
  isHighlighted: boolean;
  emphasize: boolean;
  displayLabel: string;
  opacity: number;
}

export function clampGraphZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Number(Math.min(MAX_GRAPH_ZOOM, Math.max(MIN_GRAPH_ZOOM, zoom)).toFixed(2));
}

export function clampGraphPan(
  pan: GraphPanOffset,
  viewWidth: number,
  viewHeight: number,
  zoom: number,
): GraphPanOffset {
  const safeZoom = clampGraphZoom(zoom);
  const maxX = Math.max(0, Math.round((viewWidth * Math.max(1, safeZoom)) / 2));
  const maxY = Math.max(0, Math.round((viewHeight * Math.max(1, safeZoom)) / 2));
  const x = Number.isFinite(pan.x) ? Math.min(maxX, Math.max(-maxX, pan.x)) : 0;
  const y = Number.isFinite(pan.y) ? Math.min(maxY, Math.max(-maxY, pan.y)) : 0;
  return { x, y };
}

export function buildGraphViewportTransform(
  viewWidth: number,
  viewHeight: number,
  zoom: number,
  pan: GraphPanOffset = { x: 0, y: 0 },
): string | undefined {
  const safeZoom = clampGraphZoom(zoom);
  const clampedPan = clampGraphPan(pan, viewWidth, viewHeight, safeZoom);
  if (safeZoom === 1 && clampedPan.x === 0 && clampedPan.y === 0) return undefined;
  const tx = Number(((viewWidth / 2) * (1 - safeZoom) + clampedPan.x).toFixed(2));
  const ty = Number(((viewHeight / 2) * (1 - safeZoom) + clampedPan.y).toFixed(2));
  return `translate(${tx}, ${ty}) scale(${safeZoom})`;
}

export function computeGraphHighlight(
  centerId: string | null,
  selectedNodeId: string | null,
  selectedEdgeId: string | null,
  edges: readonly GraphEdge[],
): GraphHighlightSet | null {
  if (centerId !== null || (!selectedNodeId && !selectedEdgeId)) return null;
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  if (selectedNodeId) {
    nodeIds.add(selectedNodeId);
    for (const edge of edges) {
      if (edge.source_id === selectedNodeId || edge.target_id === selectedNodeId) {
        edgeIds.add(edge.id);
        nodeIds.add(edge.source_id);
        nodeIds.add(edge.target_id);
      }
    }
  } else if (selectedEdgeId) {
    const targetEdge = edges.find((e) => e.id === selectedEdgeId);
    if (targetEdge) {
      edgeIds.add(targetEdge.id);
      nodeIds.add(targetEdge.source_id);
      nodeIds.add(targetEdge.target_id);
    }
  }
  return { nodeIds, edgeIds };
}

export function annotateDuplicateGraphNodeNames(nodes: readonly GraphNode[]): GraphNode[] {
  return annotateDuplicateConceptNames(nodes);
}

function computeEdgeLabelBox(displayName: string, labelX: number, labelY: number) {
  const width = Math.max(46, displayName.length * 14 + 18);
  const height = 22;
  return { x: labelX - width / 2, y: labelY - height / 2, width, height };
}

export function buildGraphEdgeRenderItems(params: {
  edges: readonly RenderedEdge[];
  selectedEdgeId: string | null;
  selectedNodeId: string | null;
  highlight: GraphHighlightSet | null;
  externalEmphasis: ReadonlySet<string> | null;
}): GraphEdgeRenderItem[] {
  const { edges, selectedEdgeId, selectedNodeId, highlight, externalEmphasis } = params;
  return edges.map(({ edge, pathD, labelX, labelY }) => {
    const isSelected = edge.id === selectedEdgeId;
    const passesExternal = externalEmphasis
      ? externalEmphasis.has(edge.source_id) && externalEmphasis.has(edge.target_id)
      : true;
    const isHighlighted = passesExternal && (highlight ? highlight.edgeIds.has(edge.id) : true);
    const isIncident =
      Boolean(selectedNodeId) &&
      (edge.source_id === selectedNodeId || edge.target_id === selectedNodeId);
    const emphasize = isSelected || isIncident;
    return {
      edge,
      pathD,
      labelX,
      labelY,
      labelBox: computeEdgeLabelBox(edge.relation_display_name, labelX, labelY),
      isSelected,
      isHighlighted,
      emphasize,
      opacity: isHighlighted ? 1 : 0.22,
    };
  });
}

export function buildGraphNodeRenderItems(params: {
  nodes: readonly PositionedNode[];
  selectedNodeId: string | null;
  highlight: GraphHighlightSet | null;
  externalEmphasis: ReadonlySet<string> | null;
}): GraphNodeRenderItem[] {
  const { nodes, selectedNodeId, highlight, externalEmphasis } = params;
  return nodes.map((item) => {
    const isSelected = item.node.id === selectedNodeId;
    const passesExternal = externalEmphasis ? externalEmphasis.has(item.node.id) : true;
    const isHighlighted =
      passesExternal && (highlight ? highlight.nodeIds.has(item.node.id) : true);
    return {
      item,
      isSelected,
      isHighlighted,
      emphasize: item.isCenter || isSelected,
      displayLabel: truncateLabel(item.node.name, item.isCenter ? 20 : 18),
      opacity: isHighlighted ? 1 : 0.28,
    };
  });
}
