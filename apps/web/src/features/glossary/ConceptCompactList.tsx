import { ConceptStatusDot, PiiBadge } from "@/components/shell/StatusBadge";
import {
  formatConceptError,
  formatPendingExcerpt,
  resolveConceptCardKey,
} from "@/features/glossary/concept-card-content";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { ConceptCard, ConceptGroup, ConceptGroupBy } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, Popconfirm, Tooltip, Typography, theme } from "antd";
import { type KeyboardEvent, type MouseEvent, useMemo, useState } from "react";

export interface ConceptCompactListProps {
  groups: ConceptGroup[];
  groupBy: ConceptGroupBy;
  /** 归并建议已涉及的 pending_key（这些卡不在分节行里重复出现）。 */
  excludedPendingKeys: ReadonlySet<string>;
  /** v1.4 M14c：在待确认页签启用多选 Checkbox 与顶部批量确认/忽略轻操作条。 */
  enablePendingBatchActions?: boolean;
  onOpenCard: (card: ConceptCard) => void;
}

interface CompactRowProps {
  card: ConceptCard;
  selectable?: boolean;
  checked?: boolean;
  onToggleSelect?: (pendingKey: string, nextChecked: boolean) => void;
  onOpen: () => void;
}

/** 紧凑行：可选多选框 + 状态灯 + 名称 + 别名 + 行尾摘录或错误 + PII 点，点行进详情。 */
function ConceptCompactRow({
  card,
  selectable = false,
  checked = false,
  onToggleSelect,
  onOpen,
}: CompactRowProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const isInvalid = card.format_status === "invalid";
  const firstAlias = card.aliases[0] ?? "";
  const isPending = card.certification === "pending";
  const isReady = card.ready_to_confirm === true;
  const pendingKey = card.pending_key ?? card.id;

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
      className="flex cursor-pointer items-center gap-2 px-3 py-2 transition-colors duration-150 ease-out"
      style={{ background: hovered ? token.colorFillQuaternary : "transparent" }}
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
              onChange={(e) => onToggleSelect?.(pendingKey, e.target.checked)}
              aria-label={`选择 ${card.name}`}
              data-testid="pending-batch-checkbox"
            />
          ) : (
            <Tooltip title="缺少简介或核心要点（未满足 VAL-03），请点开补全后再确认">
              <span className="inline-flex items-center">
                <Checkbox
                  disabled
                  aria-label={`${card.name}（缺少简介或核心要点）`}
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
          : isPending
            ? formatPendingExcerpt(card)
            : card.summary}
      </span>
      {card.pii_tagged ? <PiiBadge testId="concept-card-pii-tag" /> : null}
    </div>
  );
}

/**
 * 待确认 / 格式异常页签的紧凑行列表（v1.2 ADR-068 / v1.4 M14c）：
 * 按当前视角分节；在待确认页签支持多选完整草稿条目一键批量确认/批量忽略，
 * 未满足 VAL-03 的条目置灰禁选并提示补全原因。
 */
export function ConceptCompactList({
  groups,
  groupBy,
  excludedPendingKeys,
  enablePendingBatchActions = false,
  onOpenCard,
}: ConceptCompactListProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const sections = useMemo(
    () =>
      groups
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
        .filter((section) => section.visibleItems.length > 0),
    [groups, excludedPendingKeys],
  );

  const visiblePendingCards = useMemo(
    () =>
      sections.flatMap((section) =>
        section.visibleItems.filter((card) => card.certification === "pending"),
      ),
    [sections],
  );

  const readyPendingKeys = useMemo(
    () =>
      visiblePendingCards
        .filter((card) => card.ready_to_confirm === true)
        .map((card) => card.pending_key ?? card.id),
    [visiblePendingCards],
  );

  const readyKeySet = useMemo(() => new Set(readyPendingKeys), [readyPendingKeys]);
  const validSelectedKeys = useMemo(
    () => selectedKeys.filter((key) => readyKeySet.has(key)),
    [selectedKeys, readyKeySet],
  );
  const selectedKeySet = useMemo(() => new Set(validSelectedKeys), [validSelectedKeys]);

  const batchConfirmMutation = useMutation({
    mutationFn: (pendingKeys: string[]) =>
      apiClient.batchConfirmConcepts({ pending_keys: pendingKeys }),
    onSuccess: async (res) => {
      setSelectedKeys([]);
      if (res.skipped.length === 0) {
        toast.success(`已批量确认并落盘 ${res.confirmed.length} 个概念`);
      } else {
        toast.info(
          `已确认 ${res.confirmed.length} 个概念，跳过 ${res.skipped.length} 个（${res.skipped[0]?.reason ?? "未满足校验"}）`,
        );
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "批量确认失败，请重试。");
    },
  });

  const batchRejectMutation = useMutation({
    mutationFn: (pendingKeys: string[]) =>
      apiClient.batchRejectConcepts({ pending_keys: pendingKeys }),
    onSuccess: async (res) => {
      setSelectedKeys([]);
      if (res.skipped.length === 0) {
        toast.info(`已批量忽略 ${res.rejected_keys.length} 个待确认概念`);
      } else {
        toast.info(`已忽略 ${res.rejected_keys.length} 个，跳过 ${res.skipped.length} 个`);
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "批量忽略失败，请重试。");
    },
  });

  const busy = batchConfirmMutation.isPending || batchRejectMutation.isPending;
  const allReadySelected =
    readyPendingKeys.length > 0 &&
    validSelectedKeys.length === Math.min(readyPendingKeys.length, 50);
  const someReadySelected =
    validSelectedKeys.length > 0 &&
    validSelectedKeys.length < Math.min(readyPendingKeys.length, 50);

  const handleToggleOne = (pendingKey: string, nextChecked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev.filter((k) => readyKeySet.has(k)));
      if (nextChecked) {
        next.add(pendingKey);
      } else {
        next.delete(pendingKey);
      }
      return [...next];
    });
  };

  return (
    <div className="space-y-4" data-testid="concept-compact-list" data-group-by={groupBy}>
      {enablePendingBatchActions && visiblePendingCards.length > 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] px-3 py-2"
          style={{
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
          data-testid="pending-batch-toolbar"
        >
          <div className="flex items-center gap-2.5">
            <Checkbox
              checked={allReadySelected}
              indeterminate={someReadySelected}
              disabled={readyPendingKeys.length === 0 || busy}
              onChange={(e) =>
                setSelectedKeys(e.target.checked ? readyPendingKeys.slice(0, 50) : [])
              }
              data-testid="pending-batch-select-all"
            >
              全选可确认（{readyPendingKeys.length}）
            </Checkbox>
            {validSelectedKeys.length > 0 ? (
              <span style={{ color: token.colorTextSecondary }}>
                已选 {validSelectedKeys.length} 项
              </span>
            ) : readyPendingKeys.length === 0 ? (
              <span style={{ color: token.colorTextTertiary }}>
                暂无满足完整草稿条件的条目，请先点开补全简介与要点
              </span>
            ) : null}
          </div>

          {validSelectedKeys.length > 0 ? (
            <div className="flex items-center gap-2">
              <Typography.Text
                type="secondary"
                className="micro"
                data-testid="batch-confirm-excerpt-notice"
              >
                出处摘录将对团队可见
              </Typography.Text>
              <Button
                type="primary"
                size="small"
                loading={batchConfirmMutation.isPending}
                disabled={busy}
                onClick={() => batchConfirmMutation.mutate(validSelectedKeys)}
                data-testid="btn-batch-confirm-concepts"
              >
                批量确认 ({validSelectedKeys.length})
              </Button>
              <Popconfirm
                title={`确认永久忽略选中的 ${validSelectedKeys.length} 个待确认概念？`}
                description="忽略后将写入永久驳回记录，以后不会再出现。"
                okText="永久忽略"
                okButtonProps={{ danger: true, loading: batchRejectMutation.isPending }}
                cancelText="取消"
                onConfirm={() => batchRejectMutation.mutate(validSelectedKeys)}
              >
                <Button
                  size="small"
                  danger
                  loading={batchRejectMutation.isPending}
                  disabled={busy}
                  data-testid="btn-batch-reject-concepts"
                >
                  批量忽略 ({validSelectedKeys.length})
                </Button>
              </Popconfirm>
              <Button
                size="small"
                type="text"
                disabled={busy}
                onClick={() => setSelectedKeys([])}
                data-testid="btn-batch-clear-selection"
              >
                取消
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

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
            {visibleItems.map((card) => {
              const key = card.pending_key ?? card.id;
              return (
                <ConceptCompactRow
                  key={resolveConceptCardKey(card)}
                  card={card}
                  selectable={enablePendingBatchActions}
                  checked={selectedKeySet.has(key)}
                  onToggleSelect={handleToggleOne}
                  onOpen={() => onOpenCard(card)}
                />
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
