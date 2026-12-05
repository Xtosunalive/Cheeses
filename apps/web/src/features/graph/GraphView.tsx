import {
  ActiveExpansionCard,
  type GraphExpansionTarget,
} from "@/components/shell/ActiveExpansionCard";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { RELATION_TYPES, RELATION_TYPE_DISPLAY_NAMES, type RelationType } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, Select, Spin, Typography, theme } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { GraphCanvas } from "./GraphCanvas";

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

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  const certifiedOptions = useMemo(() => {
    return (certifiedListQuery.data?.items ?? []).filter(
      (item) => item.certification === "certified" && item.format_status === "valid",
    );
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
    if (resolvedCenterId) {
      onUpdateGraphRoute({ centerId: undefined, relationType });
    }
  }, [resolvedCenterId, onUpdateGraphRoute, relationType]);

  // Press Escape anywhere in GraphView to clear selection and return to full graph
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (selection !== null || resolvedCenterId !== null)) {
        handleBackgroundReset();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, resolvedCenterId, handleBackgroundReset]);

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
            <div className="flex items-center gap-2">
              <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
                中心概念
              </span>
              <Select<string>
                size="middle"
                showSearch
                optionFilterProp="searchText"
                value={resolvedCenterId ?? ""}
                onChange={(val) => {
                  const nextId = val || undefined;
                  onUpdateGraphRoute({ centerId: nextId, relationType });
                  setSelection(nextId ? { kind: "node", id: nextId } : null);
                }}
                className="w-[196px]"
                options={[
                  {
                    value: "",
                    label: "全部概念（全局）",
                    summary: "",
                    searchText: "全部概念 全局",
                  },
                  ...certifiedOptions.map((item) => ({
                    value: item.id,
                    label: item.name,
                    summary: item.summary,
                    searchText: `${item.name} ${item.summary}`,
                  })),
                ]}
                optionRender={(option) => (
                  <div className="min-w-0 py-0.5">
                    <div className="truncate font-medium" style={{ color: token.colorText }}>
                      {option.data.label}
                    </div>
                    {option.data.summary ? (
                      <div className="truncate" style={{ color: token.colorTextTertiary }}>
                        {option.data.summary}
                      </div>
                    ) : null}
                  </div>
                )}
                data-testid="graph-center-select"
                data-selected-value={resolvedCenterId ?? ""}
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
                关系类型
              </span>
              <Select<string>
                size="middle"
                value={relationType ?? ""}
                onChange={(val) => {
                  const nextRel = (val || undefined) as RelationType | undefined;
                  onUpdateGraphRoute({
                    centerId: resolvedCenterId ?? undefined,
                    relationType: nextRel,
                  });
                }}
                className="w-[144px]"
                options={[
                  { value: "", label: "全部" },
                  ...RELATION_TYPES.map((typeKey) => ({
                    value: typeKey,
                    label: RELATION_TYPE_DISPLAY_NAMES[typeKey],
                  })),
                ]}
                data-testid="graph-relation-filter"
              />
            </div>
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
