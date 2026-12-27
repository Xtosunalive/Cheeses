import { theme } from "antd";
import { useMemo } from "react";
import type { V313GraphEdge, V313GraphNode } from "./v313-demo-data";

export function GraphSvgCanvas({
  nodes,
  edges,
  selectedId,
  visibleNodeIds,
  zoom,
  onSelectNode,
}: {
  nodes: V313GraphNode[];
  edges: V313GraphEdge[];
  selectedId: string;
  visibleNodeIds: ReadonlySet<string>;
  zoom: number;
  onSelectNode: (id: string) => void;
}) {
  const { token } = theme.useToken();
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  return (
    <svg
      viewBox="0 0 560 360"
      className="h-full w-full select-none"
      role="img"
      aria-label="概念关系图谱画布"
    >
      <defs>
        <pattern id="v313-graph-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx={1} cy={1} r={1} style={{ fill: "var(--graph-dot-color)" }} />
        </pattern>
        <marker
          id="v313-arrow-default"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={token.colorTextTertiary} />
        </marker>
        <marker
          id="v313-arrow-active"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={token.colorPrimary} />
        </marker>
      </defs>
      <rect x={0} y={0} width={560} height={360} fill="url(#v313-graph-dot-grid)" />
      <g transform={`translate(${280 * (1 - zoom)}, ${180 * (1 - zoom)}) scale(${zoom})`}>
        {edges.map((edge) => {
          const from = nodeMap.get(edge.from);
          const to = nodeMap.get(edge.to);
          if (!from || !to) return null;
          const bothVisible = visibleNodeIds.has(from.id) && visibleNodeIds.has(to.id);
          const isIncident = edge.from === selectedId || edge.to === selectedId;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const len = Math.hypot(dx, dy) || 1;
          const x1 = from.x + (dx / len) * 34;
          const y1 = from.y + (dy / len) * 20;
          const x2 = to.x - (dx / len) * 34;
          const y2 = to.y - (dy / len) * 22;
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;
          return (
            <g key={`${edge.from}-${edge.to}`} opacity={bothVisible ? 1 : 0.2}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={isIncident ? token.colorPrimary : token.colorTextTertiary}
                strokeWidth={isIncident ? 1.75 : 1.25}
                strokeDasharray={edge.dashed ? "5 4" : undefined}
                markerEnd={
                  edge.dashed
                    ? undefined
                    : isIncident
                      ? "url(#v313-arrow-active)"
                      : "url(#v313-arrow-default)"
                }
              />
              <rect
                x={midX - 20}
                y={midY - 10}
                width={40}
                height={20}
                rx={4}
                fill={token.colorBgContainer}
                stroke={token.colorBorderSecondary}
                strokeWidth={0.75}
              />
              <text
                x={midX}
                y={midY + 4}
                textAnchor="middle"
                className="micro"
                fill={isIncident ? token.colorPrimary : token.colorTextSecondary}
              >
                {edge.label}
              </text>
            </g>
          );
        })}
        {nodes.map((node) => {
          const isSelected = node.id === selectedId;
          const isVisible = visibleNodeIds.has(node.id);
          return (
            <g
              key={node.id}
              transform={`translate(${node.x - 74}, ${node.y - 20})`}
              opacity={isVisible ? 1 : 0.24}
              className="cursor-pointer"
              tabIndex={0}
              onClick={() => onSelectNode(node.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectNode(node.id);
                }
              }}
            >
              <rect
                width={148}
                height={40}
                rx={10}
                fill={isSelected ? token.colorPrimary : token.colorBgContainer}
                stroke={isSelected ? token.colorPrimary : token.colorBorder}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <text
                x={74}
                y={24}
                textAnchor="middle"
                className="micro"
                fill={isSelected ? token.colorBgContainer : token.colorText}
              >
                {node.label}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
