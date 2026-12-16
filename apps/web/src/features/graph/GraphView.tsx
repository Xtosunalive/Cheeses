import { ActiveExpansionCard } from "@/components/shell/ActiveExpansionCard";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import type { RelationType } from "@cheeses/shared";
import { Card, theme } from "antd";
import type { CSSProperties } from "react";
import { GraphCanvas } from "./GraphCanvas";
import { GraphFilterControls } from "./GraphFilterControls";
import { GraphM25Controls } from "./GraphM25Controls";
import { GraphEmptyState, GraphErrorState, GraphLoadingState } from "./GraphViewStates";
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
}

export function GraphView({
  centerId,
  relationType,
  libraryName,
  onUpdateGraphRoute,
  onOpenConcept,
  onOpenDocument,
  onGoToConcepts,
}: GraphViewProps) {
  const { token } = theme.useToken();
  const state = useGraphViewState({ centerId, relationType, onUpdateGraphRoute });

  if (state.certifiedListQuery.isLoading && !state.graphQuery.data) {
    return <GraphLoadingState />;
  }

  // AC-R7-07 诚实四态：图谱查询失败必须先于空态分支，绝不伪装「暂无概念图谱」
  if (state.graphQuery.isError && !state.graphQuery.data) {
    return (
      <GraphErrorState
        error={state.graphQuery.error}
        onRetry={() => void state.graphQuery.refetch()}
      />
    );
  }

  if (state.certifiedOptions.length === 0 && state.nodes.length === 0) {
    return <GraphEmptyState onGoToConcepts={onGoToConcepts} />;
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
      <div className="absolute top-4 left-4 z-20" data-testid="graph-filter-bar">
        <Card
          size="small"
          style={{
            background: "var(--graph-glass-bg)",
            backdropFilter: "blur(8px)",
            boxShadow: token.boxShadowSecondary,
          }}
          styles={{ body: { padding: "8px 12px" } }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <GraphFilterControls
              certifiedOptions={state.certifiedOptions}
              resolvedCenterId={state.resolvedCenterId}
              relationType={relationType}
              onUpdateGraphRoute={onUpdateGraphRoute}
              onSelectCenter={(nextId) =>
                state.setSelection(nextId ? { kind: "node", id: nextId } : null)
              }
            />

            <GraphM25Controls
              components={state.componentsQuery.data?.components ?? []}
              componentFilter={state.componentFilter}
              onComponentFilterChange={(componentId) => {
                state.setComponentFilter(componentId);
                state.setFarPair(null);
              }}
              farPair={state.farPair}
              onSelectPair={(pair) => {
                state.setFarPair(pair);
                state.setComponentFilter(null);
              }}
              farHintCount={state.farHintsQuery.data?.items.length}
            />
          </div>
        </Card>
      </div>

      <div className="h-full w-full">
        <GraphCanvas
          centerId={state.resolvedCenterId}
          nodes={state.nodes}
          edges={state.edges}
          selectedNodeId={state.selection?.kind === "node" ? state.selection.id : null}
          selectedEdgeId={state.selection?.kind === "edge" ? state.selection.id : null}
          emphasisNodeIds={state.emphasisNodeIds}
          onSelectNode={(node) => state.setSelection({ kind: "node", id: node.id })}
          onSelectEdge={(edge) => state.setSelection({ kind: "edge", id: edge.id })}
          onBackgroundClick={state.handleBackgroundReset}
        />
      </div>

      {state.resolvedCenterId ? (
        <div
          className="pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-focus-hint"
        >
          当前聚焦 1 跳邻域，点击空白处返回全图
        </div>
      ) : state.edges.length === 0 && state.nodes.length > 0 ? (
        <div
          className="pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-no-edges-hint"
        >
          暂无显式关联关系，点击节点可查看简介与要点
        </div>
      ) : null}

      {state.expansionTarget ? (
        <div className="absolute top-4 right-4 z-20">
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
