import { ActiveExpansionCard } from "@/components/shell/ActiveExpansionCard";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { useLibraryActivation } from "@/lib/use-library-activation";
import type { RelationType } from "@cheeses/shared";
import { theme } from "antd";
import { type CSSProperties, useState } from "react";
import { GraphCanvas } from "./GraphCanvas";
import { GraphFilterControls } from "./GraphFilterControls";
import { GraphEmptyState, GraphErrorState, GraphLoadingState } from "./GraphViewStates";
import { GRAPH_ZOOM_STEP, clampGraphZoom } from "./graph-canvas-helpers";
import { useGraphViewState } from "./useGraphViewState";

export interface GraphViewProps {
  centerId?: string;
  relationType?: RelationType;
  libraryName: string;
  onUpdateGraphRoute: (params: { centerId?: string; relationType?: RelationType }) => void;
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onGoToConcepts: () => void;
  onGoSearch?: () => void;
  onLibraryActivated?: () => void;
}

export function GraphView({
  centerId,
  relationType,
  libraryName,
  onUpdateGraphRoute,
  onOpenConcept,
  onOpenDocument,
  onGoToConcepts,
  onGoSearch,
  onLibraryActivated,
}: GraphViewProps) {
  const { token } = theme.useToken();
  const state = useGraphViewState({ centerId, relationType, onUpdateGraphRoute });
  const { mountDemoLibrary, mountingDemo } = useLibraryActivation({
    onActivated: onLibraryActivated,
  });
  const [zoom, setZoom] = useState(1);

  if (state.certifiedListQuery.isLoading && !state.graphQuery.data) {
    return <GraphLoadingState />;
  }

  // 诚实四态：图谱查询失败必须先于空态分支，绝不伪装「暂无概念图谱」
  if (state.graphQuery.isError && !state.graphQuery.data) {
    return (
      <GraphErrorState
        error={state.graphQuery.error}
        onRetry={() => void state.graphQuery.refetch()}
      />
    );
  }

  if (state.certifiedOptions.length === 0 && state.nodes.length === 0) {
    return (
      <GraphEmptyState
        onGoToConcepts={onGoToConcepts}
        onGoSearch={onGoSearch}
        onTryDemo={onLibraryActivated ? () => void mountDemoLibrary() : undefined}
        tryingDemo={mountingDemo}
      />
    );
  }

  const hintStyle: CSSProperties = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
    color: token.colorTextTertiary,
  };

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="graph-view"
    >
      <SemanticPageTitle title="图谱" />
      <div
        className="cheeses-capsule-bar absolute top-3 left-3 z-20 flex flex-nowrap items-center rounded-[10px] px-3 py-1.5"
        style={{
          background: "var(--graph-glass-bg)",
          border: `1px solid ${token.colorBorderSecondary}`,
          backdropFilter: "blur(8px)",
          boxShadow: token.boxShadowSecondary,
        }}
        data-testid="graph-filter-bar"
      >
        <GraphFilterControls
          certifiedOptions={state.certifiedOptions}
          resolvedCenterId={state.resolvedCenterId}
          relationType={relationType}
          onUpdateGraphRoute={onUpdateGraphRoute}
          onSelectCenter={(nextId) =>
            state.setSelection(nextId ? { kind: "node", id: nextId } : null)
          }
          zoom={zoom}
          onZoomIn={() => setZoom((z) => clampGraphZoom(z + GRAPH_ZOOM_STEP))}
          onZoomOut={() => setZoom((z) => clampGraphZoom(z - GRAPH_ZOOM_STEP))}
          onZoomReset={() => setZoom(1)}
        />
      </div>

      <div className="h-full w-full">
        <GraphCanvas
          centerId={state.resolvedCenterId}
          nodes={state.nodes}
          edges={state.edges}
          selectedNodeId={state.selection?.kind === "node" ? state.selection.id : null}
          selectedEdgeId={state.selection?.kind === "edge" ? state.selection.id : null}
          zoom={zoom}
          emphasisNodeIds={state.emphasisNodeIds}
          onSelectNode={(node) => state.setSelection({ kind: "node", id: node.id })}
          onSelectEdge={(edge) => state.setSelection({ kind: "edge", id: edge.id })}
          onBackgroundClick={state.handleBackgroundReset}
        />
      </div>

      {state.resolvedCenterId ? (
        <div
          className="micro pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-focus-hint"
        >
          当前聚焦 1 跳邻域，点击空白处返回全图
        </div>
      ) : state.edges.length === 0 && state.nodes.length > 0 ? (
        <div
          className="micro pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-no-edges-hint"
        >
          暂无显式关联关系，点击节点可查看简介与要点
        </div>
      ) : null}

      {state.expansionTarget ? (
        <div
          className="absolute top-[68px] right-4 z-20 max-h-[calc(100%-84px)] overflow-y-auto"
          data-testid="graph-expansion-container"
        >
          <ActiveExpansionCard
            target={state.expansionTarget}
            libraryName={libraryName}
            isFocusedCenter={
              state.expansionTarget.kind === "node" &&
              state.resolvedCenterId === state.expansionTarget.node.id
            }
            onClose={() => state.setSelection(null)}
            onOpenConcept={onOpenConcept}
            onOpenDocument={onOpenDocument}
            onFocusNode={state.handleFocusNode}
          />
        </div>
      ) : null}
    </div>
  );
}
