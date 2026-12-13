import type { ConceptGroupBy, ConceptStatusFilter } from "@cheeses/shared";
import { useState } from "react";
import { useConceptTypesQuery } from "./ConceptTypeField";
import {
  type ConceptOverviewGroupBy,
  defaultGroupByForScope,
  isConceptOverviewLocalGroupBy,
  isGroupByAvailableInScope,
} from "./concept-overview-layout";
import { readGroupByPreference, writeGroupByPreference } from "./group-by-preference";

export interface ConceptOverviewInitialFilters {
  status?: ConceptStatusFilter;
  tag?: string;
  groupBy?: ConceptGroupBy;
  q?: string;
}

export interface ConceptOverviewFilterValues {
  status: ConceptStatusFilter;
  tag: string;
  groupBy: ConceptOverviewGroupBy;
  q: string;
}

/** 回写路由的筛选值：分组视角已归一为路由白名单认识的 domain / dir / file。 */
export interface ConceptOverviewRouteFilters extends Omit<ConceptOverviewFilterValues, "groupBy"> {
  groupBy: ConceptGroupBy;
}

/**
 * 概念列表当前分组视角（v3.5 M32 / ADR-110 ②）。
 *
 * 取值优先级：URL `group_by` > 浏览器本地偏好 > 作用域默认值。来源在挂载时一次性判定
 * （宿主按作用域 remount），「自动默认」与「用户手选」严格区分：只有手选才写本地偏好、
 * 才回写 URL，自动兜底值两处都不落。域内自动默认要先知道库内是否注册了概念类型，
 * 才能在「按概念类型 / 按目录」间兜底，期间 `listQueryReady` 为 false，列表查询暂缓。
 */
function useConceptGroupBy(input: { domainId?: string; initialGroupBy?: ConceptGroupBy }): {
  groupBy: ConceptOverviewGroupBy;
  isAutoGroupBy: boolean;
  listQueryReady: boolean;
  setGroupBy: (next: ConceptOverviewGroupBy) => void;
} {
  const inDomain = Boolean(input.domainId);
  const [initialChosen] = useState<ConceptOverviewGroupBy | null>(() => {
    const fromUrl = input.initialGroupBy;
    if (fromUrl && isGroupByAvailableInScope(fromUrl, inDomain)) return fromUrl;
    const stored = readGroupByPreference();
    if (stored && isGroupByAvailableInScope(stored, inDomain)) return stored;
    return null;
  });
  const [picked, setPicked] = useState<ConceptOverviewGroupBy | null>(null);
  const isAutoGroupBy = picked === null && initialChosen === null;

  const conceptTypesQuery = useConceptTypesQuery(isAutoGroupBy && inDomain);
  // 类型清单未返回前按「已注册」处理，避免触发器文案先「按目录」再跳「按概念类型」
  const hasConceptTypes = conceptTypesQuery.isSuccess
    ? (conceptTypesQuery.data?.items.length ?? 0) > 0
    : true;

  const groupBy = picked ?? initialChosen ?? defaultGroupByForScope(inDomain, hasConceptTypes);
  const listQueryReady = !isAutoGroupBy || !inDomain || conceptTypesQuery.isSuccess;

  const setGroupBy = (next: ConceptOverviewGroupBy) => {
    setPicked(next);
    writeGroupByPreference(next);
  };

  return { groupBy, isAutoGroupBy, listQueryReady, setGroupBy };
}

/**
 * 概念列表筛选状态与变更入口（自 ConceptsOverview 抽出守 400 行红线）：
 * 状态页签 / 标签 / 分组视角 / 搜索四项筛选统一经 `applyFilter` 变更。
 * 回写路由时自动兜底值与本地维度归一为 domain（路由白名单只认 domain / dir / file）。
 */
export function useConceptOverviewFilters(input: {
  domainId?: string;
  initialFilters?: ConceptOverviewInitialFilters;
  /** 任何筛选变化时先执行（宿主重置组卡页码并同步返回态内存）。 */
  onBeforeChange: () => void;
  onFiltersChange?: (filters: ConceptOverviewRouteFilters) => void;
}): {
  status: ConceptStatusFilter;
  selectedTag: string;
  searchText: string;
  groupBy: ConceptOverviewGroupBy;
  listQueryReady: boolean;
  applyFilter: (patch: Partial<ConceptOverviewFilterValues>) => void;
  resetFilters: () => void;
} {
  const [status, setStatus] = useState<ConceptStatusFilter>(input.initialFilters?.status ?? "all");
  const [selectedTag, setSelectedTag] = useState(input.initialFilters?.tag ?? "");
  const [searchText, setSearchText] = useState(input.initialFilters?.q ?? "");
  const { groupBy, isAutoGroupBy, listQueryReady, setGroupBy } = useConceptGroupBy({
    domainId: input.domainId,
    initialGroupBy: input.initialFilters?.groupBy,
  });

  const applyFilter = (patch: Partial<ConceptOverviewFilterValues>) => {
    const next = {
      status: patch.status ?? status,
      tag: patch.tag ?? selectedTag,
      groupBy: patch.groupBy ?? groupBy,
      q: patch.q ?? searchText,
    };
    if (patch.status !== undefined) setStatus(patch.status);
    if (patch.tag !== undefined) setSelectedTag(patch.tag);
    if (patch.groupBy !== undefined) setGroupBy(patch.groupBy);
    if (patch.q !== undefined) setSearchText(patch.q);
    input.onBeforeChange();
    const routable =
      isConceptOverviewLocalGroupBy(next.groupBy) || (patch.groupBy === undefined && isAutoGroupBy)
        ? "domain"
        : next.groupBy;
    input.onFiltersChange?.({ ...next, groupBy: routable });
  };

  return {
    status,
    selectedTag,
    searchText,
    groupBy,
    listQueryReady,
    applyFilter,
    resetFilters: () => applyFilter({ status: "all", tag: "", q: "" }),
  };
}
