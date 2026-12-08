import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ConceptGroup, ConceptGroupSummary } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type ConceptOverviewGroupBy,
  groupConceptCardsLocally,
  isConceptOverviewLocalGroupBy,
} from "./concept-overview-layout";

/**
 * v3.1 M25 本地分组与组级汇总 hook（自 ConceptsOverview 拆出守单文件 ≤ 400 行红线，AGENTS §3）：
 * 「类型 / 生命周期」两个本地分组维度的成员归组 + 组头服务端真值汇总。
 *
 * 两组来源一致性：组头计数调 `GET /api/assist/concept-group-summaries` 以服务端
 * `summarizeConceptGroupCounts` 真值渲染（概念数/关系数/证据数，裸数字）；该投影与概念列表
 * 同判定谓词（`resolveConceptEffectiveDomainIds` 有效域成员口径）；差异仅在服务端汇总不含
 * 待确认候选、本地成员归组含之——组头概念数恒以服务端真值优先，本地成员数仅作兜底。
 */
export function useConceptLocalGrouping(input: {
  groupBy: ConceptOverviewGroupBy;
  domainId?: string;
  items: ConceptCard[];
  serverGroups: ConceptGroup[];
}) {
  const { groupBy, domainId, items, serverGroups } = input;
  const isLocalGroupBy = isConceptOverviewLocalGroupBy(groupBy);

  const summariesQuery = useQuery({
    queryKey: ["assist-concept-group-summaries", domainId ?? null],
    queryFn: () => apiClient.fetchConceptGroupSummaries(domainId),
    enabled: isLocalGroupBy,
  });

  // 本地「按概念类型」分组的组名用已注册类型显示名（未分类兜底殿后）
  const typeLabelsQuery = useQuery({
    queryKey: ["ontology-concept-types"],
    queryFn: () => apiClient.listConceptTypes(),
    enabled: groupBy === "type",
    staleTime: 30_000,
  });
  const localTypeLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const def of typeLabelsQuery.data?.items ?? []) {
      map.set(def.key, def.label);
    }
    return map;
  }, [typeLabelsQuery.data]);

  const activeSummaries: ConceptGroupSummary[] = useMemo(() => {
    if (!isLocalGroupBy) return [];
    return groupBy === "type"
      ? (summariesQuery.data?.by_type ?? [])
      : (summariesQuery.data?.by_lifecycle ?? []);
  }, [isLocalGroupBy, groupBy, summariesQuery.data]);

  const displayGroups: ConceptGroup[] = useMemo(() => {
    if (!isLocalGroupBy) return serverGroups;
    const summaryByKey = new Map(activeSummaries.map((s) => [s.group_key, s]));
    const local = groupConceptCardsLocally(items, groupBy, localTypeLabels);
    return local.map((group) => {
      const summary = summaryByKey.get(group.key);
      // 组头概念数以服务端真值优先（组仍出现的前提是本地有成员；服务端多出的组不虚造）
      return summary ? { ...group, count: summary.concept_count } : group;
    });
  }, [isLocalGroupBy, serverGroups, groupBy, activeSummaries, items, localTypeLabels]);

  const groupSummaryTotalsByKey = useMemo(() => {
    if (!isLocalGroupBy) return undefined;
    const map = new Map<string, { relationCount: number; evidenceCount: number }>();
    for (const s of activeSummaries) {
      map.set(s.group_key, {
        relationCount: s.relation_count_total,
        evidenceCount: s.evidence_count_total,
      });
    }
    return map;
  }, [isLocalGroupBy, activeSummaries]);

  return {
    isLocalGroupBy,
    summariesQuery,
    displayGroups,
    groupSummaryTotalsByKey,
  };
}
