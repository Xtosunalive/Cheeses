import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  type ConceptCard,
  type ConceptTypeDef,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type ConceptOverviewLocalGroupBy,
  groupConceptCardsLocally,
} from "./concept-overview-layout";

/** 概念表格视图共享常量与小工具（自 ConceptTableView 拆出守单文件 ≤ 240 行红线）。 */

/** 「未分类」筛选值与显示名（概念类型本地分组的兜底组同键）。 */
const UNCLASSIFIED_FILTER = "__unclassified__";
export const UNCLASSIFIED_LABEL = "未分类";

/** 更新时间解析（无值 / 不可解析回退负无穷，排序稳定垫底）。 */
export function parseTimestamp(raw: string | undefined): number {
  if (!raw) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/** 构造表格类型筛选选项（已注册类型 + 实际卡片中的未知类型 + 未分类兜底）。 */
export function buildTypeFilterOptions(
  conceptTypes: ReadonlyArray<ConceptTypeDef>,
  items: ReadonlyArray<ConceptCard>,
) {
  const options: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  for (const def of conceptTypes) {
    seen.add(def.key);
    options.push({ value: def.key, label: def.label });
  }
  for (const item of items) {
    if (item.type && !seen.has(item.type)) {
      seen.add(item.type);
      options.push({ value: item.type, label: item.type });
    }
  }
  options.push({ value: UNCLASSIFIED_FILTER, label: UNCLASSIFIED_LABEL });
  return options;
}

/** 按当前表格内类型筛选过滤卡片列表。 */
export function filterConceptsByType(
  items: ReadonlyArray<ConceptCard>,
  selectedType: string | undefined,
): ConceptCard[] {
  if (!selectedType) return [...items];
  if (selectedType === UNCLASSIFIED_FILTER) {
    return items.filter((item) => !item.type);
  }
  return items.filter((item) => item.type === selectedType);
}

/** 按本地分组维度聚合表格分组及同源汇总（概念数 / 关系数 / 证据数）。 */
export function buildTableGroupSections(
  items: ReadonlyArray<ConceptCard>,
  groupDimension: ConceptOverviewLocalGroupBy,
  typeLabelByKey: ReadonlyMap<string, string>,
) {
  return groupConceptCardsLocally(items, groupDimension, typeLabelByKey).map((group) => ({
    ...group,
    summary: {
      concept_count: group.items.length,
      relation_count_total: group.items.reduce((sum, card) => sum + card.relations_count, 0),
      evidence_count_total: group.items.reduce((sum, card) => sum + card.evidence_count, 0),
    },
  }));
}

/** 解析知识域显示名映射（优先复用宿主传入，缺省降级拉取）。 */
export function useResolvedDomainNames(domainNameByIdProp?: ReadonlyMap<string, string>) {
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: async () => {
      if (typeof apiClient.listDomains !== "function") return { domains: [], ontology_version: 1 };
      try {
        return await apiClient.listDomains();
      } catch {
        return { domains: [], ontology_version: 1 };
      }
    },
    enabled: domainNameByIdProp === undefined || domainNameByIdProp.size === 0,
    staleTime: 30_000,
    retry: false,
  });

  return useMemo(() => {
    const map = new Map<string, string>([[DEFAULT_DOMAIN_ID, DEFAULT_DOMAIN_NAME]]);
    for (const d of domainsQuery.data?.domains ?? []) map.set(d.id, d.name);
    if (domainNameByIdProp) {
      for (const [id, name] of domainNameByIdProp.entries()) map.set(id, name);
    }
    return map;
  }, [domainsQuery.data?.domains, domainNameByIdProp]);
}
