import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { useMemo } from "react";

export interface GraphCanvasProps {
  centerId: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (node: GraphNode) => void;
  onSelectEdge: (edge: GraphEdge) => void;
  onBackgroundClick: () => void;
}

interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  isCenter: boolean;
}

const VIEW_WIDTH = 960;
const VIEW_HEIGHT = 600;
const CENTER_X = 410;
const CENTER_Y = 300;
const RADIUS_X = 250;
const RADIUS_Y = 195;

function measureNodeBox(name: string, isCenter: boolean): { width: number; height: number } {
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

function truncateLabel(name: string, maxUnits: number): string {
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

export function GraphCanvas({
  centerId,
  nodes,
  edges,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onBackgroundClick,
}: GraphCanvasProps) {
  const layout = useMemo(() => {
    const effectiveCenterId =
      centerId ?? nodes.find((n) => n.is_center)?.id ?? nodes[0]?.id ?? null;
    const centerNode = nodes.find((n) => n.id === effectiveCenterId) ?? null;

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
        x: CENTER_X,
        y: CENTER_Y,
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
        x: Math.round(CENTER_X + RADIUS_X * Math.cos(angle)),
        y: Math.round(CENTER_Y + RADIUS_Y * Math.sin(angle)),
        width: box.width,
        height: box.height,
        isCenter: false,
      });
    });

    const pairGroups = new Map<string, GraphEdge[]>();
    for (const edge of edges) {
      const pairKey = [edge.source_id, edge.target_id].sort().join("::");
      const group = pairGroups.get(pairKey) ?? [];
      group.push(edge);
      pairGroups.set(pairKey, group);
    }

    const renderedEdges = edges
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

        return {
          edge,
          pathD,
          labelX,
          labelY,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    return {
      nodes: Array.from(positioned.values()),
      edges: renderedEdges,
    };
  }, [centerId, nodes, edges]);

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      className="h-full w-full select-none"
      data-testid="graph-svg"
      role="img"
      aria-label="已确认概念一跳关系图谱"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onBackgroundClick();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onBackgroundClick();
        }
      }}
    >
      <defs>
        <marker
          id="graph-arrow-default"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--slate-9)" />
        </marker>
        <marker
          id="graph-arrow-selected"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--indigo-9)" />
        </marker>
      </defs>

      <g>
        {layout.edges.map(({ edge, pathD, labelX, labelY }) => {
          const isSelected = edge.id === selectedEdgeId;
          const labelWidth = Math.max(46, edge.relation_display_name.length * 14 + 18);

          return (
            <g
              key={edge.id}
              tabIndex={0}
              data-testid="graph-edge"
              data-edge-id={edge.id}
              data-relation-type={edge.relation_type}
              className="cursor-pointer focus:outline-none"
              onClick={(event) => {
                event.stopPropagation();
                onSelectEdge(edge);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectEdge(edge);
                }
              }}
            >
              <path d={pathD} fill="none" stroke="transparent" strokeWidth={16} />
              <path
                d={pathD}
                fill="none"
                stroke={isSelected ? "var(--indigo-9)" : "var(--slate-8)"}
                strokeWidth={isSelected ? 2 : 1.25}
                markerEnd={isSelected ? "url(#graph-arrow-selected)" : "url(#graph-arrow-default)"}
              />
              <rect
                x={labelX - labelWidth / 2}
                y={labelY - 11}
                width={labelWidth}
                height={22}
                rx={5}
                fill={isSelected ? "var(--indigo-3)" : "var(--surface-elevated)"}
                stroke={isSelected ? "var(--indigo-7)" : "var(--border-hairline)"}
                strokeWidth={0.75}
              />
              <text
                x={labelX}
                y={labelY + 4}
                textAnchor="middle"
                fontSize={12}
                fontWeight={isSelected ? 600 : 500}
                fill={isSelected ? "var(--indigo-11)" : "var(--text-secondary)"}
              >
                {edge.relation_display_name}
              </text>
            </g>
          );
        })}
      </g>

      <g>
        {layout.nodes.map((item) => {
          const isSelected = item.node.id === selectedNodeId;
          const displayLabel = truncateLabel(item.node.name, item.isCenter ? 20 : 18);

          return (
            <g
              key={item.node.id}
              tabIndex={0}
              transform={`translate(${item.x - item.width / 2}, ${item.y - item.height / 2})`}
              data-testid="graph-node"
              data-node-id={item.node.id}
              data-node-name={item.node.name}
              data-is-center={item.isCenter ? "true" : "false"}
              className="cursor-pointer focus:outline-none"
              onClick={(event) => {
                event.stopPropagation();
                onSelectNode(item.node);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectNode(item.node);
                }
              }}
            >
              <rect
                width={item.width}
                height={item.height}
                rx={10}
                fill={
                  item.isCenter
                    ? "var(--indigo-3)"
                    : isSelected
                      ? "var(--slate-3)"
                      : "var(--surface-elevated)"
                }
                stroke={isSelected || item.isCenter ? "var(--indigo-8)" : "var(--border-strong)"}
                strokeWidth={isSelected || item.isCenter ? 1.25 : 0.75}
              />
              <text
                x={item.width / 2}
                y={item.height / 2 + 4.5}
                textAnchor="middle"
                fontSize={13}
                fontWeight={item.isCenter ? 600 : 500}
                fill={item.isCenter ? "var(--indigo-11)" : "var(--text-primary)"}
              >
                {displayLabel}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
