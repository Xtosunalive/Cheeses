import { ConceptStatusDot } from "@/components/shell/StatusBadge";
import {
  formatConceptError,
  formatPendingExcerpt,
  pathLineForGroupBy,
} from "@/features/concepts/concept-card-content";
import type { ConceptCard, ConceptGroupBy } from "@cheeses/shared";
import { Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useState } from "react";

export interface ConceptMiniCardProps {
  card: ConceptCard;
  /** 当前分组视角：决定就地展开的路径行给目录列表还是文件列表。 */
  groupBy: ConceptGroupBy;
  onOpen: () => void;
}

/**
 * 概念小卡（v1.2 ADR-068 ④ / 契约 07 §三.8）：默认最小单行 = 状态灯 + 名称 + 标签 ≤2
 * + PII 点；鼠标扫过（或键盘聚焦）就地展开（grid-template-rows 0fr→1fr 原地撑开、
 * 推动下方内容属预期，不用浮层）：别名、路径行、按状态给内容与跨篇 / 来源有改动提示。
 * 无四格指标条、无状态文字；点击直进概念详情（pending 由调用方走 onOpenPending）。
 */
export function ConceptMiniCard({ card, groupBy, onOpen }: ConceptMiniCardProps) {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
  const isInvalid = card.format_status === "invalid";
  const isPending = card.certification === "pending";
  const shownTags = card.tags.slice(0, 2);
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
      className="cursor-pointer overflow-hidden rounded-[8px] transition-colors duration-150 ease-out"
      style={{
        border: `1px solid ${expanded ? token.colorBorder : token.colorBorderSecondary}`,
        background: expanded ? token.colorBgContainer : "transparent",
      }}
      data-testid="concept-card"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
    >
      {/* 默认最小单行 */}
      <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5">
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
        {shownTags.length > 0 ? (
          <span className="flex shrink-0 items-center gap-1">
            {shownTags.map((tag) => (
              <span
                key={tag}
                className="truncate rounded-[4px] px-1.5"
                style={{ background: token.colorFillQuaternary, color: token.colorTextTertiary }}
              >
                {tag}
              </span>
            ))}
          </span>
        ) : null}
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
          <div
            className="space-y-1 px-2.5 pb-2 pt-1.5"
            style={{ borderTop: `1px dashed ${token.colorBorderSecondary}` }}
          >
            {card.aliases.length > 0 ? (
              <div className="truncate" style={{ color: token.colorTextTertiary }}>
                {card.aliases.join("、")}
              </div>
            ) : null}
            {paths.length > 0 ? (
              <div className="truncate" style={{ color: token.colorTextQuaternary }}>
                {paths.join(" · ")}
              </div>
            ) : null}
            {isInvalid && card.format_error ? (
              <div className="truncate" style={{ color: token.colorError }}>
                {formatConceptError(card.format_error)}
              </div>
            ) : isPending ? (
              <div className="truncate" style={{ color: token.colorTextSecondary }}>
                {formatPendingExcerpt(card)}
              </div>
            ) : (
              <>
                {card.summary ? (
                  <div className="truncate" style={{ color: token.colorTextSecondary }}>
                    {card.summary}
                  </div>
                ) : null}
                <ul className="m-0 list-none space-y-0.5 p-0">
                  {card.key_points_preview.slice(0, 2).map((point, idx) => (
                    <li
                      key={`${card.id}-mini-point-${idx}`}
                      className="flex items-center gap-1.5"
                      style={{ color: token.colorTextTertiary }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-1 w-1 shrink-0 rounded-full"
                        style={{ background: token.colorPrimary }}
                      />
                      <span className="truncate">{point}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {(card.evidence_doc_count ?? 0) > 1 || card.has_drifted_source ? (
              <div className="truncate" style={{ color: token.colorTextTertiary }}>
                {(card.evidence_doc_count ?? 0) > 1 ? `跨 ${card.evidence_doc_count} 篇` : ""}
                {(card.evidence_doc_count ?? 0) > 1 && card.has_drifted_source ? " · " : ""}
                {card.has_drifted_source ? "来源有改动" : ""}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
