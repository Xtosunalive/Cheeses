import type {
  ConceptCard,
  ConceptGroup,
  ConceptGroupBy,
  ConceptStatusFilter,
} from "@cheeses/shared";
import { type RefObject, useEffect, useRef, useState } from "react";
import { readConceptViewMemory, writeConceptViewMemory } from "./view-memory";

export const CONCEPT_STATUS_TABS: ReadonlyArray<{
  key: ConceptStatusFilter;
  label: string;
  testId: string;
}> = [
  { key: "all", label: "全部", testId: "concept-tab-all" },
  { key: "pending", label: "待确认", testId: "concept-tab-pending" },
  { key: "certified", label: "已确认", testId: "concept-tab-certified" },
  { key: "invalid", label: "格式异常", testId: "concept-tab-invalid" },
];

/**
 * v3.1 M25（ADR-104 / VAL-15）：概念库分组维度扩展——在既有服务端 group_by
 * （domain / dir / file，shared `ConceptGroupBySchema` 已冻结）之外新增两个
 * **前端本地分组**维度：按概念类型 / 按生命周期。本地维度不传 server `group_by`
 * 参数，成员列表与组头汇总计数均由已加载概念本地归组（v3.2 #73：计数真值源已切换
 * 为 `useConceptLocalGrouping` 与成员同源本地聚合，服务端 concept-group-summaries
 * 仅保留 API 级对账用途，UI 不再消费）。
 */
const CONCEPT_OVERVIEW_LOCAL_GROUP_DIMENSIONS = ["type", "lifecycle"] as const;
export type ConceptOverviewLocalGroupBy = (typeof CONCEPT_OVERVIEW_LOCAL_GROUP_DIMENSIONS)[number];
export type ConceptOverviewGroupBy = ConceptGroupBy | ConceptOverviewLocalGroupBy;

export function isConceptOverviewLocalGroupBy(value: string): value is ConceptOverviewLocalGroupBy {
  return (CONCEPT_OVERVIEW_LOCAL_GROUP_DIMENSIONS as readonly string[]).includes(value);
}

/**
 * v3.5 M32（ADR-110 ②）：具体知识域内列表已按域过滤，「按知识域」恒为单组，故在该作用域不可选。
 * URL 与本地偏好带来的记忆值若在当前作用域不可用，回落作用域默认值且不覆盖记忆。
 */
export function isGroupByAvailableInScope(
  groupBy: ConceptOverviewGroupBy,
  inDomain: boolean,
): boolean {
  return !inDomain || groupBy !== "domain";
}

/** 作用域默认视角：全部概念按知识域；具体知识域按概念类型，库内未注册类型时退按目录。 */
export function defaultGroupByForScope(
  inDomain: boolean,
  hasConceptTypes: boolean,
): ConceptOverviewGroupBy {
  if (!inDomain) return "domain";
  return hasConceptTypes ? "type" : "dir";
}

const UNCATEGORIZED_GROUP_KEY = "uncategorized";
const UNCATEGORIZED_GROUP_LABEL = "未分类";

/**
 * 卡片生命周期归属（v3.1 M25）：服务端已投影 `ConceptCard.lifecycle`（缺省「启用中」），
 * 此处防御式读取兼容过期缓存载荷——字段缺失时按「启用中」处理，绝不断言未投影字段。
 * 组头计数与成员同源本地聚合（v3.2 #73：真值源为 useConceptLocalGrouping，非服务端汇总）。
 */
function cardLifecycleOf(card: ConceptCard): "active" | "retired" {
  const raw = (card as { lifecycle?: unknown }).lifecycle;
  return raw === "retired" ? "retired" : "active";
}

/**
 * 生命周期维度归组键（v3.2 #72）：待确认候选（`certification === "pending"`）尚无
 * 生命周期归属，单独成「待确认」组殿前——不再无标注混入「启用中」。
 */
type ConceptLifecycleGroupKey = "pending" | "active" | "retired";

function lifecycleGroupKeyOf(card: ConceptCard): ConceptLifecycleGroupKey {
  return card.certification === "pending" ? "pending" : cardLifecycleOf(card);
}

const LIFECYCLE_GROUP_LABELS: Record<ConceptLifecycleGroupKey, string> = {
  pending: "待确认",
  active: "启用中",
  retired: "已退役",
};

const LIFECYCLE_GROUP_ORDER: Record<ConceptLifecycleGroupKey, number> = {
  pending: 0,
  active: 1,
  retired: 2,
};

/**
 * 本地分组（v3.1 M25）：按概念类型（`type` 未分类兜底「未分类」组殿后）或生命周期
 * （v3.2 #72：待确认候选独立「待确认」组殿前，启用中 / 已退役）把已加载概念归为
 * 既有 `ConceptGroup` 形状，供组卡网格 / 紧凑行 / 表格视图三处复用。组头 `count`
 * 一律取本组成员数（与组级关系 / 证据汇总同源于 `useConceptLocalGrouping` 的同一
 * `items` 数组），任何筛选态下组头计数与组内详情严格一致。
 */
export function groupConceptCardsLocally(
  items: ReadonlyArray<ConceptCard>,
  dimension: ConceptOverviewLocalGroupBy,
  typeLabelByKey?: ReadonlyMap<string, string>,
): ConceptGroup[] {
  const buckets = new Map<string, { label: string; order: number; items: ConceptCard[] }>();
  items.forEach((card, index) => {
    if (dimension === "type") {
      const key = card.type?.trim() || UNCATEGORIZED_GROUP_KEY;
      const label = card.type?.trim()
        ? (typeLabelByKey?.get(card.type) ?? card.type)
        : UNCATEGORIZED_GROUP_LABEL;
      const bucket = buckets.get(key) ?? { label, order: index, items: [] };
      bucket.items.push(card);
      buckets.set(key, bucket);
      return;
    }
    const lifecycle = lifecycleGroupKeyOf(card);
    const bucket = buckets.get(lifecycle) ?? {
      label: LIFECYCLE_GROUP_LABELS[lifecycle],
      order: LIFECYCLE_GROUP_ORDER[lifecycle],
      items: [],
    };
    bucket.items.push(card);
    buckets.set(lifecycle, bucket);
  });

  const entries = [...buckets.entries()];
  if (dimension === "type") {
    // 未分类兜底组恒殿后；其余按首现顺序（与已注册类型清单顺序最接近的稳定排序）
    entries.sort((a, b) => {
      if (a[0] === UNCATEGORIZED_GROUP_KEY) return 1;
      if (b[0] === UNCATEGORIZED_GROUP_KEY) return -1;
      return a[1].order - b[1].order;
    });
  } else {
    entries.sort((a, b) => a[1].order - b[1].order);
  }

  return entries.map(([key, bucket]) => ({
    key,
    label: bucket.label,
    count: bucket.items.length,
    items: bucket.items,
  }));
}

const GRID_GAP = 12;
const GROUP_CARD_UNIT_HEIGHT = 116;
const TWO_COL_MIN_WIDTH = 640;
const PAGE_VERTICAL_PADDING = 32;
const PAGINATION_RESERVE = 48;

/** 归并建议已涉及的 pending 卡不在下方列表重复呈现。 */
export function isPendingCardIncluded(excludedPendingKeys: ReadonlySet<string>) {
  return (card: ConceptCard): boolean =>
    !(
      card.certification === "pending" &&
      card.pending_key &&
      excludedPendingKeys.has(card.pending_key)
    );
}

/** 滚动容器级一次测量（ResizeObserver；未测得前返回 0，由调用方走「展示全部」兜底）。 */
export function useMeasuredSize(): [
  RefObject<HTMLDivElement | null>,
  { width: number; height: number },
] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** 返回态恢复（AC-R12-05）：数据首次就绪时按返回态内存重开弹窗；组已不存在则清掉内存。 */
export function useGroupModalRestore(
  ready: boolean,
  groups: ReadonlyArray<ConceptGroup>,
  onRestore: (next: { key: string; page: number } | null) => void,
): void {
  const restoreDoneRef = useRef(false);
  useEffect(() => {
    if (restoreDoneRef.current || !ready) return;
    restoreDoneRef.current = true;
    const memory = readConceptViewMemory();
    if (!memory.openGroupKey) return;
    if (groups.some((group) => group.key === memory.openGroupKey)) {
      onRestore({ key: memory.openGroupKey, page: memory.openGroupPage });
    } else {
      writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
    }
  }, [ready, groups, onRestore]);
}

/** 组卡网格视口分页估算（契约 07 §三.8：一屏不滚动，未测得尺寸时走单页全展示兜底）。 */
export function computeGroupGridLayout(
  viewportSize: { width: number; height: number },
  groupCount: number,
  groupPage: number,
): { cols: number; pageSize: number; totalPages: number; displayPage: number } {
  const cols = Math.min(960, viewportSize.width - 48) >= TWO_COL_MIN_WIDTH ? 2 : 1;
  const rows =
    viewportSize.height > 0
      ? Math.max(
          1,
          Math.floor(
            (viewportSize.height - PAGE_VERTICAL_PADDING - PAGINATION_RESERVE + GRID_GAP) /
              (GROUP_CARD_UNIT_HEIGHT + GRID_GAP),
          ),
        )
      : Number.POSITIVE_INFINITY;
  const pageSize = cols * rows;
  const totalPages = Number.isFinite(pageSize) ? Math.max(1, Math.ceil(groupCount / pageSize)) : 1;
  const displayPage = Math.min(Math.max(1, groupPage), totalPages);
  return { cols, pageSize, totalPages, displayPage };
}
