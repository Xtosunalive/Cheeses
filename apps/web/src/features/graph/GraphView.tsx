import {
  ActiveExpansionCard,
  type GraphExpansionTarget,
} from "@/components/shell/ActiveExpansionCard";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { type RelationType, isCertifiedValidConcept } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, Spin, Typography, theme } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { GraphCanvas } from "./GraphCanvas";
import { GraphFilterControls } from "./GraphFilterControls";
import { GraphM25Controls } from "./GraphM25Controls";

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
  const [selection, setSelection] = useState<
    { kind: "node"; id: string } | { kind: "edge"; id: string } | null
  >(null);
  // v3.1 M25：独立连通分量只读高亮筛选（懒加载——图谱视图挂载且有节点才拉）+ 远簇提示选中对
  const [componentFilter, setComponentFilter] = useState<number | null>(null);
  const [farPair, setFarPair] = useState<{ left: string; right: string } | null>(null);

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  const certifiedOptions = useMemo(() => {
    return (certifiedListQuery.data?.items ?? []).filter((item) => isCertifiedValidConcept(item));
  }, [certifiedListQuery.data]);

  // Default to full-graph overview (`undefined`) unless explicitly focused on a center concept
  const effectiveCenterId = centerId;

  const graphQuery = useQuery({
    queryKey: queryKeys.graph({
      center_id: effectiveCenterId,
      relation_type: relationType,
    }),
    queryFn: () =>
      apiClient.getGraph({
        center_id: effectiveCenterId,
        relation_type: relationType,
      }),
    enabled: !certifiedListQuery.isLoading || Boolean(effectiveCenterId),
  });

  const nodes = graphQuery.data?.nodes ?? [];
  const edges = graphQuery.data?.edges ?? [];
  const resolvedCenterId = graphQuery.data?.center_id ?? effectiveCenterId ?? null;

  // v3.1 M25：连通分量只读清单（复用 cleanup-scanner 同源无向连通分量口径；纯只读派生）。
  // 远簇提示查询与 FarClusterHintsPanel 共享同一 react-query 缓存键（单请求）：
  // 工具区计数徽标用其长度，面板气泡打开即取同份缓存。
  const componentsQuery = useQuery({
    queryKey: ["assist-graph-components"],
    queryFn: () => apiClient.fetchGraphComponents(),
    enabled: nodes.length > 0,
  });

  const farHintsQuery = useQuery({
    queryKey: ["assist-far-cluster-hints"],
    queryFn: () => apiClient.fetchFarClusterHints(),
    enabled: nodes.length > 0,
  });

  const selectedComponent = useMemo(
    () =>
      componentFilter === null
        ? null
        : (componentsQuery.data?.components.find((c) => c.component_id === componentFilter) ??
          null),
    [componentFilter, componentsQuery.data],
  );

  // 画布强调集：远簇选中对优先（同时高亮两端），其次连通分量成员；两者皆空 = 无筛选（像素级等效）
  const emphasisNodeIds = useMemo<ReadonlySet<string> | null>(() => {
    if (farPair) return new Set([farPair.left, farPair.right]);
    if (selectedComponent) return new Set(selectedComponent.concept_ids);
    return null;
  }, [farPair, selectedComponent]);

  // 聚焦中心切换后分量/远簇成员口径失效，重置两个只读筛选（仅在真变化时重置）
  const prevCenterRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevCenterRef.current !== resolvedCenterId) {
      prevCenterRef.current = resolvedCenterId;
      setComponentFilter(null);
      setFarPair(null);
    }
  }, [resolvedCenterId]);

  // Keep selection valid across route/data changes:
  // - In 1-hop center mode: default-select the focused center node
  // - In full-graph overview mode: keep user's current selection if still present, otherwise stay unselected
  useEffect(() => {
    if (resolvedCenterId) {
      setSelection((prev) => {
        if (prev?.kind === "node" && nodes.some((n) => n.id === prev.id)) {
          return prev;
        }
        if (prev?.kind === "edge" && edges.some((e) => e.id === prev.id)) {
          return prev;
        }
        return { kind: "node", id: resolvedCenterId };
      });
      return;
    }

    setSelection((prev) => {
      if (!prev) return null;
      if (prev.kind === "node" && nodes.some((n) => n.id === prev.id)) {
        return prev;
      }
      if (prev.kind === "edge" && edges.some((e) => e.id === prev.id)) {
        return prev;
      }
      return null;
    });
  }, [resolvedCenterId, nodes, edges]);

  const handleBackgroundReset = useCallback(() => {
    setSelection(null);
    // 点击空白 / Escape：清选中与远簇对（分量筛选属工具区筛选，保留）
    setFarPair(null);
    if (resolvedCenterId) {
      onUpdateGraphRoute({ centerId: undefined, relationType });
    }
  }, [resolvedCenterId, onUpdateGraphRoute, relationType]);

  // Press Escape anywhere in GraphView to clear selection and return to full graph
  // v3.2 #66：仅激活 farPair（selection 与聚焦中心皆空）时按 Escape 与点击画布空白同等重置
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        (selection !== null || resolvedCenterId !== null || farPair !== null)
      ) {
        handleBackgroundReset();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, resolvedCenterId, farPair, handleBackgroundReset]);

  const expansionTarget: GraphExpansionTarget | null = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "node") {
      const node = nodes.find((n) => n.id === selection.id);
      return node ? { kind: "node", node } : null;
    }
    const edge = edges.find((e) => e.id === selection.id);
    if (!edge) return null;
    const sourceNode = nodes.find((n) => n.id === edge.source_id);
    const targetNode = nodes.find((n) => n.id === edge.target_id);
    return {
      kind: "edge",
      edge,
      sourceName: sourceNode?.name ?? edge.source_id,
      targetName: targetNode?.name ?? edge.target_id,
    };
  }, [selection, nodes, edges]);

  const handleFocusNode = (nodeId: string) => {
    onUpdateGraphRoute({ centerId: nodeId, relationType });
    setSelection({ kind: "node", id: nodeId });
  };

  const hintStyle: CSSProperties = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
    color: token.colorTextTertiary,
  };

  if (certifiedListQuery.isLoading && !graphQuery.data) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spin />
      </div>
    );
  }

  // AC-R7-07 诚实四态：图谱查询失败必须先于空态分支，绝不伪装「暂无概念图谱」
  if (graphQuery.isError && !graphQuery.data) {
    return (
      <div
        className="flex h-full items-center justify-center p-6"
        style={{ background: token.colorBgContainer }}
        data-testid="graph-error-state"
      >
        <Card className="w-full max-w-[440px]">
          <SemanticPageTitle title="图谱" />
          <QueryErrorState
            error={graphQuery.error}
            onRetry={() => void graphQuery.refetch()}
            retryLabel="重试"
          />
        </Card>
      </div>
    );
  }

  if (certifiedOptions.length === 0 && nodes.length === 0) {
    return (
      <div
        className="flex h-full items-center justify-center p-6"
        style={{ background: token.colorBgContainer }}
        data-testid="graph-empty-state"
      >
        <Card className="w-full max-w-[440px] text-center">
          <SemanticPageTitle title="图谱" />
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="space-y-1">
                <Typography.Title level={4}>暂无已确认概念图谱</Typography.Title>
                <p style={{ color: token.colorTextSecondary }}>
                  图谱仅展示已确认概念与人工建立的显式关系。请先确认或新建概念后再回来浏览。
                </p>
              </div>
            }
          >
            <div className="pb-2">
              <Button type="primary" onClick={onGoToConcepts}>
                前往概念库
              </Button>
            </div>
          </Empty>
        </Card>
      </div>
    );
  }

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="graph-view"
    >
      <SemanticPageTitle title="图谱" />
      <div className="absolute top-4 left-4 z-20" data-testid="graph-filter-bar">
        {/* v1.4 视觉基线（契约 07 §三.10）：浮层玻璃化，底色走 theme.css 图谱表面常量、阴影走 token */}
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
              certifiedOptions={certifiedOptions}
              resolvedCenterId={resolvedCenterId}
              relationType={relationType}
              onUpdateGraphRoute={onUpdateGraphRoute}
              onSelectCenter={(nextId) =>
                setSelection(nextId ? { kind: "node", id: nextId } : null)
              }
            />

            {/* v3.1 M25 返工轮 2：概念群组筛选 + 远簇提示计数入口（收口 GraphM25Controls，选中对画布同时高亮两端） */}
            <GraphM25Controls
              components={componentsQuery.data?.components ?? []}
              componentFilter={componentFilter}
              onComponentFilterChange={(componentId) => {
                setComponentFilter(componentId);
                setFarPair(null);
              }}
              farPair={farPair}
              onSelectPair={(pair) => {
                setFarPair(pair);
                setComponentFilter(null);
              }}
              farHintCount={farHintsQuery.data?.items.length}
            />
          </div>
        </Card>
      </div>

      <div className="h-full w-full">
        <GraphCanvas
          centerId={resolvedCenterId}
          nodes={nodes}
          edges={edges}
          selectedNodeId={selection?.kind === "node" ? selection.id : null}
          selectedEdgeId={selection?.kind === "edge" ? selection.id : null}
          emphasisNodeIds={emphasisNodeIds}
          onSelectNode={(node) => {
            setSelection({ kind: "node", id: node.id });
          }}
          onSelectEdge={(edge) => {
            setSelection({ kind: "edge", id: edge.id });
          }}
          onBackgroundClick={handleBackgroundReset}
        />
      </div>

      {resolvedCenterId ? (
        <div
          className="pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-focus-hint"
        >
          当前聚焦 1 跳邻域，点击空白处返回全图
        </div>
      ) : edges.length === 0 && nodes.length > 0 ? (
        <div
          className="pointer-events-none absolute bottom-5 left-4 z-10 rounded-[8px] px-3 py-1.5"
          style={hintStyle}
          data-testid="graph-no-edges-hint"
        >
          暂无显式关联关系，点击节点可查看简介与要点
        </div>
      ) : null}

      {expansionTarget ? (
        <div className="absolute top-4 right-4 z-20">
          <ActiveExpansionCard
            target={expansionTarget}
            libraryName={libraryName}
            isFocusedCenter={
              expansionTarget.kind === "node" && resolvedCenterId === expansionTarget.node.id
            }
            onClose={() => setSelection(null)}
            onOpenConcept={onOpenConcept}
            onOpenDocument={onOpenDocument}
            onFocusNode={handleFocusNode}
          />
        </div>
      ) : null}
    </div>
  );
}
