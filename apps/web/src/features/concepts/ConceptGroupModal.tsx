import { ConceptMiniCard } from "@/features/concepts/ConceptMiniCard";
import { resolveConceptCardKey } from "@/features/concepts/concept-card-content";
import type { ConceptCard, ConceptGroup, ConceptGroupBy } from "@cheeses/shared";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { Button, Empty, Modal, Typography, theme } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

export interface ConceptGroupModalProps {
  open: boolean;
  group: ConceptGroup | null;
  /** 当前分组视角：弹窗卡与小卡同一就地展开口径（路径行按视角推导）。 */
  groupBy: ConceptGroupBy;
  /** 打开（或返回态恢复重开）时的初始页码（1 起）。 */
  initialPage?: number;
  onClose: () => void;
  onOpenCard: (card: ConceptCard) => void;
}

/** 弹窗卡列宽下限（契约：列数由 `minmax(250px, 1fr)` 网格按可用宽度自然产生）。 */
const MODAL_CARD_MIN_WIDTH = 250;
/** 单张收起态卡 + 网格间距的高度估算（仅做容器级一次测量，不做逐元素 DOM 测量；悬停展开属临时态，弹窗体内部滚动兜底）。 */
const MODAL_CARD_UNIT_HEIGHT = 64;
const GRID_GAP = 12;

function clampPage(page: number, pages: number): number {
  return Math.min(Math.max(1, page), Math.max(1, pages));
}

/**
 * 页大小 = 列 × 行（行夹 2–4，留白无害）；容器未测得（宽或高 ≤ 0）时返回
 * `Infinity`（展示全部、单页），保证测试与 SSR 确定性。
 */
export function computeModalPageSize(width: number, height: number): number {
  if (width <= 0 || height <= 0) return Number.POSITIVE_INFINITY;
  const cols = Math.max(1, Math.floor((width + GRID_GAP) / (MODAL_CARD_MIN_WIDTH + GRID_GAP)));
  const rows = Math.min(4, Math.max(2, Math.floor((height + GRID_GAP) / MODAL_CARD_UNIT_HEIGHT)));
  return cols * rows;
}

/**
 * 近全屏浏览弹窗（v1.2 ADR-068 ⑥ / 契约 07 §三.8 + 用户裁决 2026-12-05）：
 * `min(1400px, 100vw − 48px)` × 90vh 定高、毛玻璃遮罩、antd 默认缩放浮现动画；
 * 弹窗卡直接复用 `ConceptMiniCard`（`modal` 变体）——与小卡同一「默认名称 + 别名、
 * 悬停 / 键盘聚焦就地展开简介 + 路径」口径，弹窗体内部滚动兜底展开推动；
 * 页大小 = 列 × 行（行夹 2–4，留白无害），视口 / 数据变化页码夹到有效范围；
 * 底部「上一页 / 第 x / y 页 / 下一页」（单页显「共 N」，计数一律裸数字）；弹窗内无跳转入口。
 */
export function ConceptGroupModal({
  open,
  group,
  groupBy,
  initialPage = 1,
  onClose,
  onOpenCard,
}: ConceptGroupModalProps) {
  const { token } = theme.useToken();
  const [autoAnimateBodyRef] = useAutoAnimate();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [pageSize, setPageSize] = useState<number>(Number.POSITIVE_INFINITY);
  const [page, setPage] = useState(initialPage);

  const items = group?.items ?? [];
  const pages = Number.isFinite(pageSize) ? Math.max(1, Math.ceil(items.length / pageSize)) : 1;
  const singlePage = pages <= 1;

  // 打开 / 切组时回到初始页码（用户点开 = 1，返回态恢复 = 记忆页码）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: pages 由下方夹页 effect 单独收敛，此处若依赖 pages 会在测量落定后把页码错误重置回 initialPage；group?.key 为「切组回初始页」的重置信号
  useEffect(() => {
    if (open) setPage(clampPage(initialPage, pages));
  }, [open, group?.key, initialPage]);

  // 视口或数据变化：页码夹到有效范围。
  useEffect(() => {
    setPage((prev) => clampPage(prev, pages));
  }, [pages]);

  // 容器级测量（弹窗体可用宽高 → 列 × 行；未测得前展示全部，测试与 SSR 确定性）。
  // 挂载即测必须走 ref callback：antd v6 弹窗体经 rc-motion 门控，测量 effect 首跑时
  // bodyRef 仍为 null 且依赖不再变化，观察器会永不挂载（E2E 实证缺陷，2026-12-05 修复）。
  const measureBody = useCallback(() => {
    const node = bodyRef.current;
    if (!node) return;
    const next = computeModalPageSize(node.clientWidth, node.clientHeight);
    if (Number.isFinite(next)) setPageSize(next);
  }, []);

  const attachBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      bodyRef.current = node;
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (node) {
        measureBody();
        const observer = new ResizeObserver(measureBody);
        observer.observe(node);
        observerRef.current = observer;
      }
    },
    [measureBody],
  );

  // 弹窗体同一节点同时承担测量（ref callback）与 FLIP 补位（auto-animate）；
  // 用稳定 useCallback 合并，避免行内闭包每渲染重挂观察器
  const modalBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      autoAnimateBodyRef(node);
      attachBodyRef(node);
    },
    [autoAnimateBodyRef, attachBodyRef],
  );

  const safePage = clampPage(page, pages);
  const start = singlePage ? 0 : (safePage - 1) * pageSize;
  const visibleItems = singlePage ? items : items.slice(start, start + pageSize);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={
        group ? (
          <span className="inline-flex min-w-0 items-baseline gap-2">
            <Typography.Title level={4} className="mb-0! min-w-0 truncate">
              {group.label}
            </Typography.Title>
            <Typography.Text type="secondary" className="shrink-0 tabular-nums">
              · {items.length}
            </Typography.Text>
          </span>
        ) : null
      }
      width="min(1400px, calc(100vw - 48px))"
      centered
      footer={
        <div
          className="flex items-center justify-center gap-3"
          data-testid="concept-group-modal-footer"
        >
          {singlePage ? (
            <Typography.Text type="secondary">共 {items.length}</Typography.Text>
          ) : (
            <>
              <Button size="small" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                上一页
              </Button>
              <span className="tabular-nums" style={{ color: token.colorTextSecondary }}>
                第 {safePage} / {pages} 页
              </span>
              <Button
                size="small"
                disabled={safePage >= pages}
                onClick={() => setPage(safePage + 1)}
              >
                下一页
              </Button>
            </>
          )}
        </div>
      }
      styles={{
        container: { height: "90vh", display: "flex", flexDirection: "column" },
        body: { flex: 1, minHeight: 0, overflow: "hidden" },
        mask: { backdropFilter: "blur(4px)" },
      }}
      data-testid="concept-group-modal"
    >
      <div
        ref={modalBodyRef}
        className="h-full"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
          gap: GRID_GAP,
          alignContent: "start",
          // 按卡膨胀（用户裁决 2026-12-05）：悬停展开只撑自身卡，不拉伸同一网格行的其它卡
          alignItems: "start",
          overflowY: "auto",
        }}
      >
        {visibleItems.length > 0 ? (
          visibleItems.map((card) => (
            <ConceptMiniCard
              key={resolveConceptCardKey(card)}
              card={card}
              groupBy={groupBy}
              variant="modal"
              testId="concept-modal-card"
              onOpen={() => onOpenCard(card)}
            />
          ))
        ) : (
          <div className="col-span-full flex items-center justify-center py-10">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该组暂无概念" />
          </div>
        )}
      </div>
    </Modal>
  );
}
