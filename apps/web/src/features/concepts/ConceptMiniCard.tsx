import { ConceptStatusDot } from "@/components/shell/StatusBadge";
import { pathLineForGroupBy } from "@/features/concepts/concept-card-content";
import { ConceptCardExpansionBody } from "@/features/concepts/concept-card-expansion";
import type { ConceptCard, ConceptGroupBy } from "@cheeses/shared";
import { Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useState } from "react";

export interface ConceptMiniCardProps {
  card: ConceptCard;
  /** 当前分组视角：决定就地展开的路径行给目录列表还是文件列表。 */
  groupBy: ConceptGroupBy;
  onOpen: () => void;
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
 * （grid-template-rows 0fr→1fr 原地撑开），被推动的其它卡由宿主容器的
 * `@formkit/auto-animate` FLIP 补位动画平滑滑动到新位置（用户裁决方案 ②，共享库零手搓；
 * auto-animate 自带 prefers-reduced-motion 处理）：
 * 展开内容 = 简介（按状态给已确认 = 简介 / 待确认 = 来源摘录 / 格式异常 = 错误信息）+ 路径。
 * 无四格指标条、无标签、无要点、无状态文字；点击直进概念详情（pending 由调用方走 onOpenPending）。
 */
export function ConceptMiniCard({
  card,
  groupBy,
  onOpen,
  variant = "inline",
  testId = "concept-card",
}: ConceptMiniCardProps) {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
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
    <div
      // biome-ignore lint/a11y/useSemanticElements: 小卡整卡为可点击面且内嵌展开区富内容，语义 button 会改变其内部排版语义
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
      onFocus={() => setExpanded(true)}
      onBlur={() => setExpanded(false)}
      aria-expanded={expanded}
      className={`cursor-pointer overflow-hidden rounded-[8px] transition-colors duration-150 ease-out ${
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

      {/* 就地展开区：0fr→1fr 过渡，不用浮层 */}
      <div
        style={{
          display: "grid",
          gridTemplateRows: expanded ? "1fr" : "0fr",
          transition: "grid-template-rows 0.22s ease",
        }}
        aria-hidden={!expanded}
        data-testid="concept-card-expansion"
      >
        <div className="min-h-0 overflow-hidden">
          <ConceptCardExpansionBody card={card} paths={paths} />
        </div>
      </div>
    </div>
  );
}
