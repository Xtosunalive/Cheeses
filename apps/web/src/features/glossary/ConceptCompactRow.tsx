import { ConceptStatusDot, PiiBadge } from "@/components/shell/StatusBadge";
import { formatConceptError, formatPendingExcerpt } from "@/features/glossary/concept-card-content";
import { useAuthorDisplay } from "@/lib/author-display";
import type { ConceptCard } from "@cheeses/shared";
import { Checkbox, Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useState } from "react";
import { FreshnessDot } from "./FreshnessDot";

export interface ConceptCompactRowProps {
  card: ConceptCard;
  /** 显示多选框（仅待确认候选行生效）；缺省不显示。 */
  selectable?: boolean;
  checked?: boolean;
  /** 批量请求进行中：锁定本行多选框，避免请求期间改动选择。 */
  busy?: boolean;
  onToggleSelect?: (pendingKey: string, nextChecked: boolean) => void;
  /** 列表容器内第 2 行起绘制 1px 发丝顶边。 */
  showDivider?: boolean;
  onOpen: () => void;
}

/** 紧凑行：可选多选框 + 状态灯 + 名称 + 别名 + 作者消歧 + 行尾摘录或错误 + PII 点，点行进详情。 */
export function ConceptCompactRow({
  card,
  selectable = false,
  checked = false,
  busy = false,
  onToggleSelect,
  showDivider = false,
  onOpen,
}: ConceptCompactRowProps) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const [hovered, setHovered] = useState(false);
  const isInvalid = card.format_status === "invalid";
  const firstAlias = card.aliases[0] ?? "";
  const isPending = card.certification === "pending";
  const isReady = card.ready_to_confirm === true;
  const pendingKey = card.pending_key ?? card.id;
  // v2.0 M18（R18 / AC-R18-01）：候选行作者消歧（`姓名（部门 · 角色）`），
  // 无组织数据 / 无主候选时退化不渲染，绝不伪造部门角色。
  const authorText = isPending ? displayAuthor(card.owner_user_id) : null;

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
      // biome-ignore lint/a11y/useSemanticElements: 行整行为可点击面（多选框+状态灯+名称+行尾摘录混排），语义 button 会破坏内部控件嵌套
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors duration-150 ease-out"
      style={{
        background: hovered ? token.colorFillQuaternary : "transparent",
        borderTop: showDivider ? `1px solid ${token.colorBorderSecondary}` : undefined,
      }}
      data-testid="concept-row"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
      data-ready-to-confirm={isPending ? (isReady ? "true" : "false") : undefined}
    >
      {selectable && isPending ? (
        <span
          className="inline-flex shrink-0 items-center"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {isReady ? (
            <Checkbox
              checked={checked}
              disabled={busy}
              onChange={(e) => onToggleSelect?.(pendingKey, e.target.checked)}
              aria-label={`选择 ${card.name}`}
              data-testid="pending-batch-checkbox"
            />
          ) : (
            <Tooltip title="缺少简介，请点开补全后再确认">
              <span className="inline-flex items-center">
                <Checkbox
                  disabled
                  aria-label={`${card.name}（缺少简介）`}
                  data-testid="pending-batch-checkbox-disabled"
                />
              </span>
            </Tooltip>
          )}
        </span>
      ) : null}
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
      <FreshnessDot freshness={card.freshness} />
      {firstAlias ? (
        <span
          className="hidden shrink-0 truncate sm:inline"
          style={{ color: token.colorTextTertiary }}
        >
          {firstAlias}
        </span>
      ) : null}
      {authorText ? (
        <span
          className="hidden shrink-0 truncate sm:inline"
          style={{ color: token.colorTextTertiary }}
          data-testid="concept-row-author"
        >
          {authorText}
        </span>
      ) : null}
      <span
        className="min-w-0 flex-1 truncate text-right"
        style={{ color: isInvalid ? token.colorError : token.colorTextTertiary }}
      >
        {isInvalid && card.format_error
          ? formatConceptError(card.format_error)
          : isPending
            ? formatPendingExcerpt(card)
            : card.summary}
      </span>
      {card.pii_tagged ? <PiiBadge testId="concept-card-pii-tag" /> : null}
    </div>
  );
}
