import type { GraphExpansionTarget } from "@/components/shell/ActiveExpansionCard";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  type GraphEdge,
  type GraphNode,
  type RelationType,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type GraphSelection = { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

/** 纯函数：计算画布强调集（远簇选中对优先，其次连通分量成员；两者皆空 = null）。 */
export function resolveGraphEmphasisNodeIds(
  farPair: { left: string; right: string } | null,
  selectedComponentConceptIds: readonly string[] | null,
): ReadonlySet<string> | null {
  if (farPair) return new Set([farPair.left, farPair.right]);
  if (selectedComponentConceptIds) return new Set(selectedComponentConceptIds);
  return null;
}

/** 纯函数：根据当前选中项与图谱节点/边构造浮卡展示目标。 */
export function buildGraphExpansionTarget(
  selection: GraphSelection,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphExpansionTarget | null {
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
}

export function useGraphViewState(params: {
  centerId?: string;
  relationType?: RelationType;
  onUpdateGraphRoute: (params: { centerId?: string; relationType?: RelationType }) => void;
}) {
  const { centerId, relationType, onUpdateGraphRoute } = params;
  const [selection, setSelection] = useState<GraphSelection>(null);
  const [componentFilter, setComponentFilter] = useState<number | null>(null);
  const [farPair, setFarPair] = useState<{ left: string; right: string } | null>(null);

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  const certifiedOptions = useMemo(
    () => (certifiedListQuery.data?.items ?? []).filter((item) => isCertifiedValidConcept(item)),
    [certifiedListQuery.data],
  );

  const graphQuery = useQuery({
    queryKey: queryKeys.graph({ center_id: centerId, relation_type: relationType }),
    queryFn: () => apiClient.getGraph({ center_id: centerId, relation_type: relationType }),
    enabled: !certifiedListQuery.isLoading || Boolean(centerId),
  });

  const nodes = graphQuery.data?.nodes ?? [];
  const edges = graphQuery.data?.edges ?? [];
  const resolvedCenterId = graphQuery.data?.center_id ?? centerId ?? null;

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

  const emphasisNodeIds = useMemo(
    () => resolveGraphEmphasisNodeIds(farPair, selectedComponent?.concept_ids ?? null),
    [farPair, selectedComponent],
  );

  const prevCenterRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevCenterRef.current !== resolvedCenterId) {
      prevCenterRef.current = resolvedCenterId;
      setComponentFilter(null);
      setFarPair(null);
    }
  }, [resolvedCenterId]);

  useEffect(() => {
    if (resolvedCenterId) {
      setSelection((prev) => {
        if (prev?.kind === "node" && nodes.some((n) => n.id === prev.id)) return prev;
        if (prev?.kind === "edge" && edges.some((e) => e.id === prev.id)) return prev;
        return { kind: "node", id: resolvedCenterId };
      });
      return;
    }
    setSelection((prev) => {
      if (!prev) return null;
      if (prev.kind === "node" && nodes.some((n) => n.id === prev.id)) return prev;
      if (prev.kind === "edge" && edges.some((e) => e.id === prev.id)) return prev;
      return null;
    });
  }, [resolvedCenterId, nodes, edges]);

  const handleBackgroundReset = useCallback(() => {
    setSelection(null);
    setFarPair(null);
    if (resolvedCenterId) {
      onUpdateGraphRoute({ centerId: undefined, relationType });
    }
  }, [resolvedCenterId, onUpdateGraphRoute, relationType]);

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

  const expansionTarget = useMemo(
    () => buildGraphExpansionTarget(selection, nodes, edges),
    [selection, nodes, edges],
  );

  const handleFocusNode = (nodeId: string) => {
    onUpdateGraphRoute({ centerId: nodeId, relationType });
    setSelection({ kind: "node", id: nodeId });
  };

  return {
    selection,
    setSelection,
    componentFilter,
    setComponentFilter,
    farPair,
    setFarPair,
    certifiedListQuery,
    certifiedOptions,
    graphQuery,
    nodes,
    edges,
    resolvedCenterId,
    componentsQuery,
    farHintsQuery,
    emphasisNodeIds,
    expansionTarget,
    handleBackgroundReset,
    handleFocusNode,
  };
}
