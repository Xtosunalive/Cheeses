import type { ConceptCard, ConceptStatusFilter } from "@cheeses/shared";
import { type RefObject, useEffect, useRef, useState } from "react";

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
