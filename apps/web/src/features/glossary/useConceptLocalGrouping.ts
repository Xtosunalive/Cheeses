import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type ConceptOverviewGroupBy,
  groupConceptCardsLocally,
  isConceptOverviewLocalGroupBy,
} from "./concept-overview-layout";

/**
 * v3.1 M25 本地分组与组级汇总 hook（自 ConceptsOverview 拆出守单文件 ≤ 400 行红线，AGENTS §3）：
 * 「类型 / 生命周期」两个本地分组维度的成员归组 + 组级汇总计数。
 *
 * 计数一致性（终验裁决 #64 硬伤 2）：组头概念数与关系/证据汇总**一律由当前已加载
 * 卡片本地聚合**（`relations_count` / `evidence_count` 同源求和）——与成员归组共用
 * 同一 `items` 数组，状态页签 / 搜索 / 标签筛选 / 待确认候选任何视图态下组头计数
 * 与组内详情天然一致，绝不引入只按 domain 过滤的服务端汇总造成失配。服务端
 * `GET /api/assist/concept-group-summaries` 仅保留 API 级对账用途，UI 不再消费。
 * 「按概念类型」的组显示名仍取已注册类型清单（仅标签展示，与计数无关）。
 */
export function useConceptLocalGrouping(input: {
  groupBy: ConceptOverviewGroupBy;
  domainId?: string;
  items: ConceptCard[];
  serverGroups: ConceptGroup[];
}) {
  const { groupBy, items, serverGroups } = input;
  const isLocalGroupBy = isConceptOverviewLocalGroupBy(groupBy);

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

  const displayGroups: ConceptGroup[] = useMemo(
    () =>
      isLocalGroupBy ? groupConceptCardsLocally(items, groupBy, localTypeLabels) : serverGroups,
    [isLocalGroupBy, serverGroups, groupBy, items, localTypeLabels],
  );

  // 组级关系/证据汇总：与成员同源逐卡求和（裸数字），键与组 key 一致。
  const groupSummaryTotalsByKey = useMemo(() => {
    if (!isLocalGroupBy) return undefined;
    const map = new Map<string, { relationCount: number; evidenceCount: number }>();
    for (const group of displayGroups) {
      let relationCount = 0;
      let evidenceCount = 0;
      for (const card of group.items) {
        relationCount += card.relations_count;
        evidenceCount += card.evidence_count;
      }
      map.set(group.key, { relationCount, evidenceCount });
    }
    return map;
  }, [isLocalGroupBy, displayGroups]);

  return {
    isLocalGroupBy,
    typeLabelsQuery,
    displayGroups,
    groupSummaryTotalsByKey,
  };
}
