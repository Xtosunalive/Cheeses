import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { theme } from "antd";
import { useMemo } from "react";
import {
  type GraphEdgeRenderItem,
  type GraphNodeRenderItem,
  type GraphPanOffset,
  buildGraphEdgeRenderItems,
  buildGraphNodeRenderItems,
  buildGraphViewportTransform,
  computeGraphHighlight,
} from "./graph-canvas-helpers";
import type { GraphLayout } from "./graph-geometry";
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
  zoom?: number;
  pan?: GraphPanOffset;
  /**
   * v3.1 M25 外部强调集（连通分量成员 / 远簇提示两端，只读高亮）：
   * 提供且非空时集外节点与不在集内两端间的边按既有 token 口径降透明度；
   * 缺省 / 空集时渲染与既有行为逐像素等效（无筛选零变化）。
   */
  emphasisNodeIds?: ReadonlySet<string> | null;
}

function GraphCanvasDefs({
  defaultArrowColor,
  selectedArrowColor,
}: {
  defaultArrowColor: string;
  selectedArrowColor: string;
}) {
  return (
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
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={defaultArrowColor} />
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
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={selectedArrowColor} />
      </marker>
      <pattern id="graph-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
        <circle cx={1} cy={1} r={1} style={{ fill: "var(--graph-dot-color)" }} />
      </pattern>
    </defs>
  );
}

function GraphEdgeGroup({
  edgeItems,
  onSelectEdge,
}: {
  edgeItems: readonly GraphEdgeRenderItem[];
  onSelectEdge: (edge: GraphEdge) => void;
}) {
  const { token } = theme.useToken();
  return (
    <g>
      {edgeItems.map((entry) => (
        <g
          key={entry.edge.id}
          tabIndex={0}
          data-testid="graph-edge"
          data-edge-id={entry.edge.id}
          data-relation-type={entry.edge.relation_type}
          data-dimmed={entry.isHighlighted ? "false" : "true"}
          opacity={entry.opacity}
          className="cursor-pointer transition-opacity duration-150 focus:outline-none"
          onClick={(event) => {
            event.stopPropagation();
            onSelectEdge(entry.edge);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              onSelectEdge(entry.edge);
            }
          }}
        >
          <path d={entry.pathD} fill="none" stroke="transparent" strokeWidth={16} />
          <path
            d={entry.pathD}
            fill="none"
            stroke={entry.emphasize ? token.colorPrimary : token.colorTextTertiary}
            strokeWidth={entry.emphasize ? 1.75 : 1.25}
            markerEnd={entry.emphasize ? "url(#graph-arrow-selected)" : "url(#graph-arrow-default)"}
          />
          <rect
            x={entry.labelBox.x}
            y={entry.labelBox.y}
            width={entry.labelBox.width}
            height={entry.labelBox.height}
            rx={5}
            fill={entry.emphasize ? token.colorPrimaryBg : token.colorBgContainer}
            stroke={entry.emphasize ? token.colorPrimaryBorder : token.colorBorderSecondary}
            strokeWidth={0.75}
          />
          <text
            x={entry.labelX}
            y={entry.labelY + 4}
            textAnchor="middle"
            fontSize={12}
            fontWeight={entry.emphasize ? 600 : 500}
            fill={entry.emphasize ? token.colorPrimary : token.colorTextSecondary}
          >
            {entry.edge.relation_display_name}
          </text>
        </g>
      ))}
    </g>
  );
}

function GraphNodeGroup({
  nodeItems,
  onSelectNode,
}: {
  nodeItems: readonly GraphNodeRenderItem[];
  onSelectNode: (node: GraphNode) => void;
}) {
  const { token } = theme.useToken();
  return (
    <g>
      {nodeItems.map((entry) => {
        const { item, isSelected, isHighlighted, emphasize, displayLabel, opacity } = entry;
        const nodeFill = isSelected
          ? token.colorPrimary
          : item.isCenter
            ? token.colorPrimaryBg
            : token.colorBgContainer;
        const nodeStroke = emphasize ? token.colorPrimary : token.colorBorder;
        const textFill = isSelected
          ? token.colorBgContainer
          : item.isCenter
            ? token.colorPrimary
            : token.colorText;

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
            data-selected={isSelected ? "true" : "false"}
            opacity={opacity}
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
              fill={nodeFill}
              stroke={nodeStroke}
              strokeWidth={emphasize ? 1.5 : 0.75}
            />
            <text
              x={item.width / 2}
              y={item.height / 2 + 4.5}
              textAnchor="middle"
              fontSize={13}
              fontWeight={emphasize ? 600 : 500}
              fill={textFill}
            >
              {displayLabel}
            </text>
          </g>
        );
      })}
    </g>
  );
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
  zoom = 1,
  pan,
  emphasisNodeIds,
}: GraphCanvasProps) {
  const { token } = theme.useToken();

  const layout = useMemo<GraphLayout>(
    () =>
      centerId
        ? computeRadialCenterLayout(centerId, nodes, edges)
        : computeFullGraphLayout(nodes, edges),
    [centerId, nodes, edges],
  );
  const externalEmphasis = useMemo(
    () => (emphasisNodeIds && emphasisNodeIds.size > 0 ? emphasisNodeIds : null),
    [emphasisNodeIds],
  );
  const highlight = useMemo(
    () => computeGraphHighlight(centerId, selectedNodeId, selectedEdgeId, edges),
    [centerId, selectedNodeId, selectedEdgeId, edges],
  );
  const edgeItems = useMemo(
    () =>
      buildGraphEdgeRenderItems({
        edges: layout.edges,
        selectedEdgeId,
        selectedNodeId,
        highlight,
        externalEmphasis,
      }),
    [layout.edges, selectedEdgeId, selectedNodeId, highlight, externalEmphasis],
  );
  const nodeItems = useMemo(
    () =>
      buildGraphNodeRenderItems({
        nodes: layout.nodes,
        selectedNodeId,
        highlight,
        externalEmphasis,
      }),
    [layout.nodes, selectedNodeId, highlight, externalEmphasis],
  );
  const viewportTransform = useMemo(
    () => buildGraphViewportTransform(layout.viewWidth, layout.viewHeight, zoom, pan),
    [layout.viewWidth, layout.viewHeight, zoom, pan],
  );

  return (
    <svg
      viewBox={`0 0 ${layout.viewWidth} ${layout.viewHeight}`}
      className="h-full w-full select-none"
      data-testid="graph-svg"
      data-graph-mode={centerId ? "center" : "full"}
      role="img"
      aria-label={centerId ? "已确认概念一跳聚焦图谱" : "已确认概念全图关系总览"}
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackgroundClick();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onBackgroundClick();
      }}
    >
      <GraphCanvasDefs
        defaultArrowColor={token.colorTextTertiary}
        selectedArrowColor={token.colorPrimary}
      />
      <rect
        x={0}
        y={0}
        width={layout.viewWidth}
        height={layout.viewHeight}
        fill="url(#graph-dot-grid)"
        data-testid="graph-canvas-bg"
        onClick={onBackgroundClick}
        onKeyDown={(event) => {
          if (event.key === "Escape") onBackgroundClick();
        }}
      />
      <g transform={viewportTransform}>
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
        <GraphEdgeGroup edgeItems={edgeItems} onSelectEdge={onSelectEdge} />
        <GraphNodeGroup nodeItems={nodeItems} onSelectNode={onSelectNode} />
      </g>
    </svg>
  );
}
