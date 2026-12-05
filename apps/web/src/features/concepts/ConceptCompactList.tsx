import { ConceptStatusDot } from "@/components/shell/StatusBadge";
import {
  formatConceptError,
  formatPendingExcerpt,
  resolveConceptCardKey,
} from "@/features/concepts/concept-card-content";
import type { ConceptCard, ConceptGroup, ConceptGroupBy } from "@cheeses/shared";
import { Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useState } from "react";

export interface ConceptCompactListProps {
  groups: ConceptGroup[];
  groupBy: ConceptGroupBy;
  /** 归并建议已涉及的 pending_key（这些卡不在分节行里重复出现）。 */
  excludedPendingKeys: ReadonlySet<string>;
  onOpenCard: (card: ConceptCard) => void;
}

interface CompactRowProps {
  card: ConceptCard;
  onOpen: () => void;
}

/** 紧凑行：状态灯 + 名称 + 别名 + 行尾摘录或错误（错误 error 色）+ PII 点，点行进详情。 */
function ConceptCompactRow({ card, onOpen }: CompactRowProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const isInvalid = card.format_status === "invalid";
  const firstAlias = card.aliases[0] ?? "";

  const handleOpen = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    onOpen();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      // biome-ignore lint/a11y/useSemanticElements: 行整行为可点击面（状态灯+名称+别名+行尾摘录混排），语义 button 会改变内部排版语义
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="flex cursor-pointer items-center gap-2 px-3 py-2 transition-colors duration-150 ease-out"
      style={{ background: hovered ? token.colorFillQuaternary : "transparent" }}
      data-testid="concept-row"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
    >
      <ConceptStatusDot
        certification={card.certification}
        formatStatus={card.format_status}
        testId="concept-card-status-dot"
      />
      <Typography.Text
        className="max-w-[200px] shrink-0 truncate"
        style={{ color: token.colorText }}
        ellipsis={{ tooltip: card.name }}
      >
        {card.name}
      </Typography.Text>
      {firstAlias ? (
        <span
          className="hidden shrink-0 truncate sm:inline"
          style={{ color: token.colorTextTertiary }}
        >
          {firstAlias}
        </span>
      ) : null}
      <span
        className="min-w-0 flex-1 truncate text-right"
        style={{ color: isInvalid ? token.colorError : token.colorTextTertiary }}
      >
        {isInvalid && card.format_error
          ? formatConceptError(card.format_error)
          : card.certification === "pending"
            ? formatPendingExcerpt(card)
            : card.summary}
      </span>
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
  );
}

/**
 * 待确认 / 格式异常页签的紧凑行列表（v1.2 ADR-068 / 契约 07 §三.8）：
 * 按当前视角分节（分节标题 = 组名 + 可见数），每个概念一行、摘录或错误直接在行里；
 * 可见数为 0 的分节不渲染；被归并建议涉及的 pending 卡不重复出现。
 */
export function ConceptCompactList({
  groups,
  groupBy,
  excludedPendingKeys,
  onOpenCard,
}: ConceptCompactListProps) {
  const { token } = theme.useToken();
  const sections = groups
    .map((group) => ({
      group,
      visibleItems: group.items.filter(
        (card) =>
          !(
            card.certification === "pending" &&
            card.pending_key &&
            excludedPendingKeys.has(card.pending_key)
          ),
      ),
    }))
    .filter((section) => section.visibleItems.length > 0);

  return (
    <div className="space-y-4" data-testid="concept-compact-list" data-group-by={groupBy}>
      {sections.map(({ group, visibleItems }) => (
        <section key={group.key}>
          <div className="mb-1.5 flex items-baseline gap-2">
            <Typography.Text type="secondary">{group.label}</Typography.Text>
            <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
              {visibleItems.length}
            </span>
          </div>
          <div
            className="overflow-hidden rounded-[8px]"
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            {visibleItems.map((card) => (
              <ConceptCompactRow
                key={resolveConceptCardKey(card)}
                card={card}
                onOpen={() => onOpenCard(card)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
