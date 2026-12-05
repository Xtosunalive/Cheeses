import { ConceptStatusDot } from "@/components/shell/StatusBadge";
import {
  formatConceptError,
  formatPendingExcerpt,
  resolveConceptCardKey,
} from "@/features/concepts/concept-card-content";
import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
import { Button, Empty, Modal, Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";

export interface ConceptGroupModalProps {
  open: boolean;
  group: ConceptGroup | null;
  /** 打开（或返回态恢复重开）时的初始页码（1 起）。 */
  initialPage?: number;
  onClose: () => void;
  onOpenCard: (card: ConceptCard) => void;
}

/** 弹窗卡列宽下限（契约：列数由 `minmax(250px, 1fr)` 网格按可用宽度自然产生）。 */
const MODAL_CARD_MIN_WIDTH = 250;
/** 单张固定三行卡 + 网格间距的高度估算（仅做容器级一次测量，不做逐元素 DOM 测量）。 */
const MODAL_CARD_UNIT_HEIGHT = 106;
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
 * 近全屏浏览弹窗（v1.2 ADR-068 ⑥ / 契约 07 §三.8）：
 * `min(1400px, 100vw − 48px)` × 90vh 定高不滚动、毛玻璃遮罩、antd 默认缩放浮现动画；
 * 弹窗体 = `minmax(250px, 1fr)` 网格的固定三行卡（行 1 状态灯 + 名称 + PII 点、
 * 行 2 首别名、行 3 按状态单行摘要 / 摘录 / 错误），不再就地展开；
 * 页大小 = 列 × 行（行夹 2–4，留白无害），视口 / 数据变化页码夹到有效范围；
 * 底部「上一页 / 第 x / y 页 / 下一页」（单页显「共 N 个」）；弹窗内无跳转入口。
 */
export function ConceptGroupModal({
  open,
  group,
  initialPage = 1,
  onClose,
  onOpenCard,
}: ConceptGroupModalProps) {
  const { token } = theme.useToken();
  const bodyRef = useRef<HTMLDivElement | null>(null);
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

  // 容器级一次测量（弹窗体可用宽高 → 列 × 行；未测得前展示全部，测试与 SSR 确定性）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: group?.key 为「切组后重测弹窗体可用宽高」的重测信号
  useEffect(() => {
    const node = bodyRef.current;
    if (!open || !node) return;
    const measure = () => {
      const next = computeModalPageSize(node.clientWidth, node.clientHeight);
      if (Number.isFinite(next)) setPageSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, group?.key]);

  const safePage = clampPage(page, pages);
  const start = singlePage ? 0 : (safePage - 1) * pageSize;
  const visibleItems = singlePage ? items : items.slice(start, start + pageSize);

  const handleCardOpenFactory = (card: ConceptCard) => (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    onOpenCard(card);
  };

  const handleCardKeyDownFactory =
    (card: ConceptCard) => (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpenCard(card);
      }
    };

  const renderModalCard = (card: ConceptCard) => {
    const isInvalid = card.format_status === "invalid";
    return (
      <div
        key={resolveConceptCardKey(card)}
        // biome-ignore lint/a11y/useSemanticElements: 弹窗卡整卡为可点击面（状态灯+名称+别名+摘要三行混排），语义 button 会改变内部排版语义
        role="button"
        tabIndex={0}
        onClick={handleCardOpenFactory(card)}
        onKeyDown={handleCardKeyDownFactory(card)}
        className="cursor-pointer rounded-[8px] px-3 py-2.5 transition-colors duration-150 ease-out"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
        data-testid="concept-modal-card"
        data-concept-name={card.name}
        data-certification={card.certification}
        data-format-status={card.format_status}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ConceptStatusDot
            certification={card.certification}
            formatStatus={card.format_status}
            testId="concept-card-status-dot"
          />
          <Typography.Text
            className="min-w-0 flex-1 truncate"
            style={{ color: token.colorText }}
            ellipsis={{ tooltip: card.name }}
          >
            {card.name}
          </Typography.Text>
          {card.pii_tagged ? (
            <Tooltip title="来源文档含敏感信息（系统只读标记）">
              <span
                aria-label="来源文档含敏感信息（系统只读标记）"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: token.magenta }}
                data-testid="concept-card-pii-tag"
              />
            </Tooltip>
          ) : null}
        </div>
        <div
          className="mt-1.5 truncate"
          style={{ color: token.colorTextTertiary, minHeight: "1.25em" }}
        >
          {card.aliases[0] ?? ""}
        </div>
        <div className="mt-2 truncate" style={{ color: token.colorTextTertiary }}>
          {isInvalid && card.format_error ? (
            <span style={{ color: token.colorError }}>{formatConceptError(card.format_error)}</span>
          ) : card.certification === "pending" ? (
            formatPendingExcerpt(card)
          ) : (
            card.summary
          )}
        </div>
      </div>
    );
  };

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
            <Typography.Text type="secondary" className="shrink-0">
              · {items.length} 个概念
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
            <Typography.Text type="secondary">共 {items.length} 个</Typography.Text>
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
        ref={bodyRef}
        className="h-full"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
          gap: GRID_GAP,
          alignContent: "start",
          overflow: "hidden",
        }}
      >
        {visibleItems.length > 0 ? (
          visibleItems.map(renderModalCard)
        ) : (
          <div className="col-span-full flex items-center justify-center py-10">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该组暂无概念" />
          </div>
        )}
      </div>
    </Modal>
  );
}
