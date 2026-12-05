import { ConceptMiniCard } from "@/features/concepts/ConceptMiniCard";
import { resolveConceptCardKey } from "@/features/concepts/concept-card-content";
import type { ConceptCard, ConceptGroup, ConceptGroupBy, ConceptGroupJump } from "@cheeses/shared";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useState } from "react";

export interface ConceptGroupCardProps {
  group: ConceptGroup;
  groupBy: ConceptGroupBy;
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
  onOpenGroup,
  onOpenCard,
  onJump,
}: ConceptGroupCardProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  // 组内小卡展开变高时，同卡下方小卡与同列其它组卡由 auto-animate FLIP 平滑补位（用户裁决方案 ②）
  const [animateCardsRef] = useAutoAnimate();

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
    <div
      // biome-ignore lint/a11y/useSemanticElements: 组卡整卡为可点击面且内嵌跳转按钮与小卡，语义 button 嵌套交互元素不合法
      role="button"
      tabIndex={0}
      onClick={onOpenGroup}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="cursor-pointer rounded-[8px] p-3.5 transition-all duration-200 ease-out"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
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

      <div ref={animateCardsRef} className="space-y-1.5">
        {group.items.slice(0, 3).map((card) => (
          <ConceptMiniCard
            key={resolveConceptCardKey(card)}
            card={card}
            groupBy={groupBy}
            onOpen={() => onOpenCard(card)}
          />
        ))}
      </div>
    </div>
  );
}
