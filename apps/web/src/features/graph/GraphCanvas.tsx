import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { theme } from "antd";
import { useMemo } from "react";
import { type GraphLayout, truncateLabel } from "./graph-geometry";
import { computeFullGraphLayout } from "./graph-layout";
import { computeRadialCenterLayout } from "./graph-radial-layout";

export interface GraphCanvasProps {
  centerId: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (node: GraphNode) => void;
  onSelectEdge: (edge: GraphEdge) => void;
  onBackgroundClick: () => void;
  /**
   * v3.1 M25 外部强调集（连通分量成员 / 远簇提示两端，只读高亮）：
   * 提供且非空时集外节点与不在集内两端间的边按既有 token 口径降透明度；
   * 缺省 / 空集时渲染与既有行为逐像素等效（无筛选零变化）。
   */
  emphasisNodeIds?: ReadonlySet<string> | null;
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
  emphasisNodeIds,
}: GraphCanvasProps) {
  const { token } = theme.useToken();

  const layout = useMemo<GraphLayout>(() => {
    if (centerId) {
      return computeRadialCenterLayout(centerId, nodes, edges);
    }
    return computeFullGraphLayout(nodes, edges);
  }, [centerId, nodes, edges]);

  // v3.1 M25：外部强调集（分量筛选 / 远簇两端）；空集视为未启用（像素级等效）
  const externalEmphasis = useMemo(
    () => (emphasisNodeIds && emphasisNodeIds.size > 0 ? emphasisNodeIds : null),
    [emphasisNodeIds],
  );

  // Compute 1-hop highlight set when a node or edge is selected in full-graph mode
  const highlight = useMemo(() => {
    if (centerId !== null || (!selectedNodeId && !selectedEdgeId)) {
      return null;
    }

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
  }, [centerId, selectedNodeId, selectedEdgeId, edges]);

  return (
    <svg
      viewBox={`0 0 ${layout.viewWidth} ${layout.viewHeight}`}
      className="h-full w-full select-none"
      data-testid="graph-svg"
      data-graph-mode={centerId ? "center" : "full"}
      role="img"
      aria-label={centerId ? "已确认概念一跳聚焦图谱" : "已确认概念全图关系总览"}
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
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={token.colorTextTertiary} />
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
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={token.colorPrimary} />
        </marker>
        {/* v1.4 视觉基线（契约 07 §三.10）：20px 点阵画布底纹，色值走 theme.css 图谱表面常量（亮暗随 .dark 切换） */}
        <pattern id="graph-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx={1} cy={1} r={1} style={{ fill: "var(--graph-dot-color)" }} />
        </pattern>
      </defs>

      <rect
        x={0}
        y={0}
        width={layout.viewWidth}
        height={layout.viewHeight}
        fill="url(#graph-dot-grid)"
        data-testid="graph-canvas-bg"
        onClick={onBackgroundClick}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onBackgroundClick();
          }
        }}
      />

      {layout.isolatedDividerY !== null ? (
        <g pointerEvents="none" opacity={highlight || externalEmphasis ? 0.4 : 1}>
          <line
            x1={72}
            y1={layout.isolatedDividerY}
            x2={layout.viewWidth - 72}
            y2={layout.isolatedDividerY}
            stroke={token.colorBorderSecondary}
            strokeDasharray="4 4"
            strokeWidth={1}
          />
          <text
            x={layout.viewWidth / 2}
            y={layout.isolatedDividerY + 18}
            textAnchor="middle"
            fontSize={12}
            fill={token.colorTextTertiary}
          >
            暂无显式关系的概念
          </text>
        </g>
      ) : null}

      <g>
        {layout.edges.map(({ edge, pathD, labelX, labelY }) => {
          const isSelected = edge.id === selectedEdgeId;
          // v3.1 M25：外部强调（分量/远簇）要求边两端都在集内，否则随非成员一起降透明度
          const passesExternal = externalEmphasis
            ? externalEmphasis.has(edge.source_id) && externalEmphasis.has(edge.target_id)
            : true;
          const isHighlighted =
            passesExternal && (highlight ? highlight.edgeIds.has(edge.id) : true);
          const isIncidentToSelectedNode =
            Boolean(selectedNodeId) &&
            (edge.source_id === selectedNodeId || edge.target_id === selectedNodeId);
          const emphasize = isSelected || isIncidentToSelectedNode;
          const labelWidth = Math.max(46, edge.relation_display_name.length * 14 + 18);

          return (
            <g
              key={edge.id}
              tabIndex={0}
              data-testid="graph-edge"
              data-edge-id={edge.id}
              data-relation-type={edge.relation_type}
              data-dimmed={isHighlighted ? "false" : "true"}
              opacity={isHighlighted ? 1 : 0.22}
              className="cursor-pointer transition-opacity duration-150 focus:outline-none"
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
                // 关键图谱连线 ≥3:1（契约 07 §三.2）：quaternary 亮色仅 2.07:1，改用已校准 tertiary
                stroke={emphasize ? token.colorPrimary : token.colorTextTertiary}
                strokeWidth={emphasize ? 2 : 1.25}
                markerEnd={emphasize ? "url(#graph-arrow-selected)" : "url(#graph-arrow-default)"}
              />
              <rect
                x={labelX - labelWidth / 2}
                y={labelY - 11}
                width={labelWidth}
                height={22}
                rx={5}
                fill={emphasize ? token.colorPrimaryBg : token.colorBgContainer}
                stroke={emphasize ? token.colorPrimaryBorder : token.colorBorderSecondary}
                strokeWidth={0.75}
              />
              <text
                x={labelX}
                y={labelY + 4}
                textAnchor="middle"
                fontSize={12}
                fontWeight={emphasize ? 600 : 500}
                fill={emphasize ? token.colorPrimary : token.colorTextSecondary}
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
          const passesExternal = externalEmphasis ? externalEmphasis.has(item.node.id) : true;
          const isHighlighted =
            passesExternal && (highlight ? highlight.nodeIds.has(item.node.id) : true);
          const displayLabel = truncateLabel(item.node.name, item.isCenter ? 20 : 18);
          const emphasize = item.isCenter || isSelected;

          return (
            <g
              key={item.node.id}
              tabIndex={0}
              transform={`translate(${item.x - item.width / 2}, ${item.y - item.height / 2})`}
              data-testid="graph-node"
              data-node-id={item.node.id}
              data-node-name={item.node.name}
              data-is-center={item.isCenter ? "true" : "false"}
              data-dimmed={isHighlighted ? "false" : "true"}
              opacity={isHighlighted ? 1 : 0.28}
              className="cursor-pointer transition-opacity duration-150 focus:outline-none"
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
                fill={emphasize ? token.colorPrimaryBg : token.colorBgContainer}
                stroke={emphasize ? token.colorPrimary : token.colorBorder}
                strokeWidth={emphasize ? 1.25 : 0.75}
              />
              <text
                x={item.width / 2}
                y={item.height / 2 + 4.5}
                textAnchor="middle"
                fontSize={13}
                fontWeight={emphasize ? 600 : 500}
                fill={emphasize ? token.colorPrimary : token.colorText}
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
