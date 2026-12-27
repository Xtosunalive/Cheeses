import { ConceptMiniCard } from "@/features/glossary/ConceptMiniCard";
import { resolveConceptCardKey } from "@/features/glossary/concept-card-content";
import type { ConceptCard, ConceptGroup, ConceptGroupJump } from "@cheeses/shared";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight } from "lucide-react";
import { motion } from "motion/react";
import { type KeyboardEvent, type MouseEvent, useState } from "react";
import type { ConceptOverviewGroupBy } from "./concept-overview-layout";

export interface ConceptGroupCardProps {
  group: ConceptGroup;
  groupBy: ConceptOverviewGroupBy;
  /**
   * v3.1 M25 组级汇总（本地分组维度专用）：与组内成员同源本地聚合的关系数 / 证据数
   * （裸数字，v3.2 #73：真值源为 useConceptLocalGrouping 逐卡求和，非服务端汇总）。
   * 缺省不渲染——既有服务端分组视角视觉零变化。
   */
  summaryTotals?: { relationCount: number; evidenceCount: number };
  /** 容器级受控悬停键（提升至 ConceptsOverview：悬停变化让全部兄弟卡重渲染，motion layout 才能补位）。 */
  hoveredCardKey: string | null;
  onHoverCardKeyChange: (key: string | null) => void;
  onOpenGroup: () => void;
  onOpenCard: (card: ConceptCard) => void;
  onJump: (jump: ConceptGroupJump) => void;
}

const JUMP_ACCESSIBLE_LABEL: Record<ConceptGroupJump["kind"], string> = {
  domain: "打开知识域详情",
  dir: "在文档库中打开目录",
  file: "打开文档",
};

/**
 * 组卡（v1.2 ADR-068 ③ / 契约 07 §三.8）：组名 + 卡头计数药丸（组内可见总量唯一承担者）
 * + `ArrowUpRight` 纯图标跳转按钮（仅 `jump` 存在时渲染，位于计数药丸左侧）
 * + ≤3 张概念小卡；悬停上浮（translateY(-2px) + token 阴影）。
 * 组内交互平级不嵌套：小卡点击进概念详情，组名与空白区打开浏览弹窗。
 */
export function ConceptGroupCard({
  group,
  groupBy,
  summaryTotals,
  hoveredCardKey,
  onHoverCardKeyChange,
  onOpenGroup,
  onOpenCard,
  onJump,
}: ConceptGroupCardProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpenGroup();
    }
  };

  const handleJumpClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (group.jump) onJump(group.jump);
  };

  return (
    <motion.div
      // layout="position"：仅对位移做补位投影（本卡内容增高的尺寸变化即时生效、顶边零动画，
      // 同列其它组卡被推动时平滑走位）——与组内小卡同一 FLIP 平移模型
      layout="position"
      transition={{ layout: { duration: 0.28, ease: [0.2, 0.8, 0.2, 1] } }}
      // biome-ignore lint/a11y/useSemanticElements: 组卡整卡为可点击面且内嵌跳转按钮与小卡，语义 button 嵌套交互元素不合法
      role="button"
      tabIndex={0}
      onClick={onOpenGroup}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="min-w-0 cursor-pointer rounded-[8px] p-3.5 transition-all duration-200 ease-out"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${hovered ? token.colorBorder : token.colorBorderSecondary}`,
        transform: hovered ? "translateY(-2px)" : undefined,
        boxShadow: hovered ? token.boxShadow : undefined,
      }}
      data-testid="concept-group-card"
      data-group-key={group.key}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <Typography.Text strong className="min-w-0 truncate" style={{ color: token.colorText }}>
          {group.label}
        </Typography.Text>
        <span className="flex shrink-0 items-center gap-1.5">
          {group.jump ? (
            <Tooltip title={JUMP_ACCESSIBLE_LABEL[group.jump.kind]} trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<ArrowUpRight />}
                aria-label={JUMP_ACCESSIBLE_LABEL[group.jump.kind]}
                onClick={handleJumpClick}
                data-testid="concept-group-jump"
              />
            </Tooltip>
          ) : null}
          <span
            className="rounded-full px-2.5 py-px tabular-nums"
            style={{ background: token.colorFillQuaternary, color: token.colorTextTertiary }}
            data-testid="concept-group-count"
          >
            {group.count}
          </span>
        </span>
      </div>
      {summaryTotals ? (
        <div
          className="micro mb-2 flex items-center gap-3"
          style={{ color: token.colorTextTertiary }}
          data-testid={`concept-group-summary-${group.key}`}
        >
          <span className="tabular-nums">关系 {summaryTotals.relationCount}</span>
          <span className="tabular-nums">证据 {summaryTotals.evidenceCount}</span>
        </div>
      ) : null}

      <div
        className="space-y-1.5"
        onMouseLeave={(event) => {
          // 清除双守卫：① 悬停卡被卸载时浏览器会对祖先补发 mouseleave（坐标仍在容器内）——
          // 按指针坐标判定真离开才清；② 键盘焦点仍持卡时不清（焦点优先）
          const cellbox = event.currentTarget;
          const rect = cellbox.getBoundingClientRect();
          const pointerInside =
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom;
          const focusHeld =
            document.activeElement instanceof HTMLElement &&
            cellbox.contains(document.activeElement);
          if (!pointerInside && !focusHeld) {
            onHoverCardKeyChange(null);
          }
        }}
      >
        {group.items.slice(0, 3).map((card) => {
          const cardKey = resolveConceptCardKey(card);
          return (
            <ConceptMiniCard
              key={cardKey}
              card={card}
              groupBy={groupBy}
              expanded={hoveredCardKey === cardKey}
              onHoverChange={(hovered) => onHoverCardKeyChange(hovered ? cardKey : null)}
              onOpen={() => onOpenCard(card)}
            />
          );
        })}
      </div>
    </motion.div>
  );
}
