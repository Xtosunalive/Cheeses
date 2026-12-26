import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type {
  ConceptCard,
  ConceptGroup,
  ConceptGroupBy,
  ConceptGroupJump,
  ConceptStatusFilter,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  computeGroupGridLayout,
  isConceptOverviewLocalGroupBy,
  useGroupModalRestore,
  useMeasuredSize,
} from "./concept-overview-layout";
import { installPointerTracker } from "./pointer-tracker";
import {
  type ConceptOverviewInitialFilters,
  type ConceptOverviewRouteFilters,
  useConceptOverviewFilters,
} from "./use-concept-overview-filters";
import { useConceptLocalGrouping } from "./useConceptLocalGrouping";
import { readConceptViewMemory, writeConceptViewMemory } from "./view-memory";

/** 纯函数：构造概念列表服务端查询参数（本地分组维度不传 server group_by）。 */
export function buildConceptsQueryParams(input: {
  readonly status: ConceptStatusFilter;
  readonly selectedTag: string;
  readonly domainId?: string;
  readonly groupBy: string;
  readonly searchText: string;
}) {
  const serverGroupBy: ConceptGroupBy | undefined =
    input.groupBy === "dir" || input.groupBy === "file" ? input.groupBy : undefined;
  return {
    status: input.status,
    tag: input.selectedTag || undefined,
    ...(input.domainId ? { domain_id: input.domainId } : {}),
    ...(serverGroupBy ? { group_by: serverGroupBy } : {}),
    q: input.searchText.trim() || undefined,
  };
}

function isOutdatedCard(card: ConceptCard): boolean {
  return card.freshness === "source_changed" || card.freshness === "source_deleted";
}

/** 纯函数：从服务端分组中提取域 id -> 域名称映射。 */
export function resolveGroupDomainNames(groups: readonly ConceptGroup[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const g of groups) {
    if (g.jump?.kind === "domain") map.set(g.jump.domain_id, g.label);
  }
  return map;
}

export function useConceptsOverviewState(params: {
  domainId?: string;
  initialFilters?: ConceptOverviewInitialFilters;
  onFiltersChange?: (filters: ConceptOverviewRouteFilters) => void;
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onJumpTarget: (jump: ConceptGroupJump) => void;
}) {
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [outdatedOnly, setOutdatedOnly] = useState(false);
  const [groupPage, setGroupPage] = useState(() => readConceptViewMemory().groupPage);
  const [openGroup, setOpenGroup] = useState<{ key: string; page: number } | null>(null);
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null);
  useEffect(() => {
    installPointerTracker();
  }, []);
  const [viewportRef, viewportSize] = useMeasuredSize();

  const resetGroupPage = () => {
    setGroupPage(1);
    writeConceptViewMemory({ groupPage: 1 });
  };
  const { status, selectedTag, searchText, groupBy, listQueryReady, applyFilter, resetFilters } =
    useConceptOverviewFilters({
      domainId: params.domainId,
      initialFilters: params.initialFilters,
      onBeforeChange: resetGroupPage,
      onFiltersChange: params.onFiltersChange,
    });

  const isLocalGroupBy = isConceptOverviewLocalGroupBy(groupBy);
  const queryParams = buildConceptsQueryParams({
    status,
    selectedTag,
    domainId: params.domainId,
    groupBy,
    searchText,
  });

  const listQuery = useQuery({
    queryKey: queryKeys.concepts(queryParams),
    queryFn: () => apiClient.listConcepts(queryParams),
    enabled: listQueryReady,
  });
  const listLoading = !listQueryReady || listQuery.isLoading;

  const counts = listQuery.data?.counts ?? { all: 0, pending: 0, certified: 0, invalid: 0 };
  const tags = listQuery.data?.tags ?? [];
  const items = listQuery.data?.items ?? [];
  const groups: ConceptGroup[] = listQuery.data?.groups ?? [];

  const outdatedCount = useMemo(() => items.filter(isOutdatedCard).length, [items]);
  const visibleItems = useMemo(
    () => (outdatedOnly ? items.filter(isOutdatedCard) : items),
    [items, outdatedOnly],
  );
  const filteredServerGroups = useMemo(() => {
    if (!outdatedOnly) return groups;
    return groups
      .map((g) => {
        const nextItems = g.items.filter(isOutdatedCard);
        return { ...g, items: nextItems, total: nextItems.length };
      })
      .filter((g) => g.items.length > 0);
  }, [groups, outdatedOnly]);

  const { displayGroups, groupSummaryTotalsByKey } = useConceptLocalGrouping({
    groupBy,
    items: visibleItems,
    serverGroups: filteredServerGroups,
  });
  const groupDomainNames = useMemo(() => resolveGroupDomainNames(groups), [groups]);

  const handleSetOutdatedOnly = (next: boolean) => {
    resetGroupPage();
    setOutdatedOnly(next);
  };

  const handleResetFilters = () => {
    setOutdatedOnly(false);
    resetFilters();
  };

  const isGridTab = status === "all" || status === "certified";
  const { cols, pageSize, totalPages, displayPage } = computeGroupGridLayout(
    viewportSize,
    displayGroups.length,
    groupPage,
  );

  useEffect(() => {
    if (groupPage > totalPages) {
      setGroupPage(totalPages);
      writeConceptViewMemory({ groupPage: totalPages });
    }
  }, [groupPage, totalPages]);

  useGroupModalRestore(Boolean(listQuery.data), displayGroups, setOpenGroup);

  const handlePageChange = (page: number) => {
    setGroupPage(page);
    writeConceptViewMemory({ groupPage: page });
  };

  const openGroupModal = (group: ConceptGroup) => {
    setOpenGroup({ key: group.key, page: 1 });
    writeConceptViewMemory({ openGroupKey: group.key, openGroupPage: 1 });
  };

  const closeGroupModal = () => {
    setOpenGroup(null);
    writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
  };

  const openCard = (card: ConceptCard) => {
    if (card.certification === "pending") {
      params.onOpenPending(card.pending_key ?? card.id);
    } else {
      params.onOpenCertified(card.id);
    }
  };

  const handleJumpTarget = (jump: ConceptGroupJump) => {
    writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
    params.onJumpTarget(jump);
  };

  const openGroupData = openGroup
    ? (displayGroups.find((group) => group.key === openGroup.key) ?? null)
    : null;

  return {
    viewMode,
    setViewMode,
    outdatedOnly,
    outdatedCount,
    setOutdatedOnly: handleSetOutdatedOnly,
    openGroup,
    hoveredCardKey,
    setHoveredCardKey,
    viewportRef,
    status,
    selectedTag,
    searchText,
    groupBy,
    applyFilter,
    resetFilters: handleResetFilters,
    isLocalGroupBy,
    listQuery,
    listLoading,
    counts,
    tags,
    items,
    displayGroups,
    groupSummaryTotalsByKey,
    visibleItems,
    groupDomainNames,
    isGridTab,
    cols,
    pageSize,
    displayPage,
    handlePageChange,
    openGroupModal,
    closeGroupModal,
    openCard,
    handleJumpTarget,
    openGroupData,
  };
}
