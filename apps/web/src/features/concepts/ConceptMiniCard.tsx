import { ConceptStatusDot } from "@/components/shell/StatusBadge";
import { pathLineForGroupBy } from "@/features/concepts/concept-card-content";
import { ConceptCardExpansionBody } from "@/features/concepts/concept-card-expansion";
import { isRealPointerEnter } from "@/features/concepts/pointer-tracker";
import type { ConceptCard, ConceptGroupBy } from "@cheeses/shared";
import { Tooltip, Typography, theme } from "antd";
import { motion } from "motion/react";
import type { KeyboardEvent, MouseEvent } from "react";

export interface ConceptMiniCardProps {
  card: ConceptCard;
  /** 当前分组视角：决定就地展开的路径行给目录列表还是文件列表。 */
  groupBy: ConceptGroupBy;
  onOpen: () => void;
  /** 受控展开态：由容器级 `hoveredCardKey` 统一持有——悬停键一变全部兄弟卡重渲染，
   * motion layout 投影才能对被推动的兄弟卡做平滑补位（组件内部自持 state 时兄弟不重渲染、无动画）。 */
  expanded: boolean;
  onHoverChange: (hovered: boolean) => void;
  /**
   * 渲染变体（同一交互，两处复用同一组件，用户裁决 2026-12-05「动作保持一致」）：
   * `inline` = 组卡内小卡（默认，透明底、悬停显边框）；`modal` = 浏览弹窗内卡片
   * （常显边框与内边距）。
   */
  variant?: "inline" | "modal";
  /** 弹窗内沿用契约锚点 `concept-modal-card`，组卡内默认 `concept-card`。 */
  testId?: string;
}

/**
 * 概念小卡（v1.2 ADR-068 ④ + 用户裁决 2026-12-05，组卡内与浏览弹窗内复用同一组件）：
 * 默认最小单行 = 状态灯 + 名称 + 别名 + PII 点；鼠标扫过（或键盘聚焦）就地展开
 * （`AnimatePresence` 挂载展开区，本卡尺寸即时生效、顶边零动画），被推动的其它卡
 * 由 `motion.div layout="position"` 位移投影平滑滑动补位（用户裁决方案 ② 第二次拍板：
 * auto-animate 触发模型不覆盖「兄弟卡因尺寸变化位移」→ 换共享库 motion；`ADR-072` 收口
 * 改 `layout="position"` 平移模型——整盒缩放投影的中心原点会让顶边滑过悬停即点的落点、
 * 误开组卡弹窗，E2E trace 实证；根容器 `MotionConfig reducedMotion="user"` 承载系统
 * 减弱动态偏好；悬停展开的「真实移入」判定见 `pointer-tracker`）：
 * 展开内容 = 简介（按状态给已确认 = 简介 / 待确认 = 来源摘录 / 格式异常 = 错误信息）+ 路径。
 * 无四格指标条、无标签、无要点、无状态文字；点击直进概念详情（pending 由调用方走 onOpenPending）。
 */
export function ConceptMiniCard({
  card,
  groupBy,
  onOpen,
  expanded,
  onHoverChange,
  variant = "inline",
  testId = "concept-card",
}: ConceptMiniCardProps) {
  const { token } = theme.useToken();
  const isModal = variant === "modal";
  const paths = pathLineForGroupBy(groupBy, card);

  const handleOpen = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    onOpen();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onOpen();
    }
  };

  return (
    <motion.div
      // layout="position"：仅对位移做补位投影，尺寸变化即时生效——展开向下生长时顶边
      // 零动画（中心原点的整盒缩放会让顶边滑过悬停即点的落点，误开组卡弹窗，E2E trace
      // 实证），兄弟卡被推动时仍由投影平滑走位补位（用户裁决方案 ② 的 FLIP 平移模型）
      layout="position"
      transition={{ layout: { duration: 0.28, ease: [0.2, 0.8, 0.2, 1] } }}
      // biome-ignore lint/a11y/useSemanticElements: 小卡整卡为可点击面且内嵌展开区富内容，语义 button 会改变其内部排版语义
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      onMouseEnter={(event) => {
        // 卡片新出现在静止指针下（翻页 / 返回态重开）时 Chromium 会补发 mouseenter——
        // 只对「真实移入」（最后一次指针坐标在本卡之外）展开，避免展开态随指针漂移
        if (isRealPointerEnter(event.currentTarget)) {
          onHoverChange(true);
        }
      }}
      onFocus={() => onHoverChange(true)}
      aria-expanded={expanded}
      className={`min-w-0 cursor-pointer overflow-hidden rounded-[8px] transition-colors duration-150 ease-out ${
        isModal ? "px-3 py-2.5" : "px-2.5 py-1.5"
      }`}
      style={{
        border: `1px solid ${expanded || isModal ? token.colorBorder : token.colorBorderSecondary}`,
        background: expanded || isModal ? token.colorBgContainer : "transparent",
      }}
      data-testid={testId}
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
    >
      {/* 默认最小单行：状态灯 + 名称 + 别名 + PII 点 */}
      <div className="flex min-w-0 items-center gap-2">
        <ConceptStatusDot
          certification={card.certification}
          formatStatus={card.format_status}
          testId="concept-card-status-dot"
        />
        <Typography.Text
          className="max-w-[45%] shrink-0 truncate"
          style={{ color: token.colorText }}
          ellipsis={{ tooltip: card.name }}
        >
          {card.name}
        </Typography.Text>
        {card.aliases.length > 0 ? (
          <Typography.Text
            className="min-w-0 flex-1 truncate"
            style={{ color: token.colorTextTertiary }}
            ellipsis={{ tooltip: card.aliases.join("、") }}
          >
            {card.aliases.join("、")}
          </Typography.Text>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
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

      {/* 就地展开区：单次提交以完整高度挂载（不做逐帧高度动画——增量须一次性出现在
      布局里，motion layout 投影才能让本卡与被推动的兄弟卡整体平滑走位补位） */}
      {expanded ? (
        <motion.div
          layout
          data-testid="concept-card-expansion"
          transition={{ layout: { duration: 0.28, ease: [0.2, 0.8, 0.2, 1] } }}
        >
          <ConceptCardExpansionBody card={card} paths={paths} />
        </motion.div>
      ) : null}
    </motion.div>
  );
}
