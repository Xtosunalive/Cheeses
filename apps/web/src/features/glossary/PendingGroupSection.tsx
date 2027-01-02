import { resolveConceptCardKey } from "@/features/glossary/concept-card-content";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, Popconfirm, Typography, theme } from "antd";
import { useMemo, useState } from "react";
import { ConceptCompactRow } from "./ConceptCompactRow";

/** 单次批量上限（与 `BatchPendingKeysRequestSchema` 的 `.max(50)` 一致）。 */
const BATCH_LIMIT = 50;

export interface PendingGroupSectionProps {
  group: ConceptGroup;
  /** 组内再分「可直接确认 / 需先补全」两段（「待我处理」专属视图）；缺省合并为一列。 */
  splitByReadiness?: boolean;
  onOpenCard: (card: ConceptCard) => void;
}

function PendingGroupBatchActions({
  selectedCount,
  isSingleUserMode,
  confirmPending,
  rejectPending,
  busy,
  onConfirm,
  onReject,
  onClear,
}: {
  selectedCount: number;
  isSingleUserMode: boolean;
  confirmPending: boolean;
  rejectPending: boolean;
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
  onClear: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="pending-group-actions">
      <span style={{ color: token.colorTextSecondary }}>已选 {selectedCount} 项</span>
      {isSingleUserMode ? null : (
        <Typography.Text
          type="secondary"
          className="micro"
          data-testid="batch-confirm-excerpt-notice"
        >
          出处摘录将对团队可见
        </Typography.Text>
      )}
      <Button
        type="primary"
        size="small"
        loading={confirmPending}
        disabled={busy}
        onClick={onConfirm}
        data-testid="btn-batch-confirm-concepts"
      >
        批量确认 ({selectedCount})
      </Button>
      <Popconfirm
        title={`确认永久忽略选中的 ${selectedCount} 个待确认概念？`}
        description="忽略后将写入永久驳回记录，以后不会再出现。"
        okText="永久忽略"
        okButtonProps={{ danger: true, loading: rejectPending }}
        cancelText="取消"
        onConfirm={onReject}
      >
        <Button
          size="small"
          danger
          loading={rejectPending}
          disabled={busy}
          data-testid="btn-batch-reject-concepts"
        >
          批量忽略 ({selectedCount})
        </Button>
      </Popconfirm>
      <Button
        size="small"
        type="text"
        disabled={busy}
        onClick={onClear}
        data-testid="btn-batch-clear-selection"
      >
        取消
      </Button>
    </div>
  );
}

/**
 * 候选分组分节（v2.0 `M17` 增补，`ADR-095` ③）：组头右侧「全选本组」，本组有选中时同一组头
 * 出现「已选 n 项 / 出处摘录将对团队可见 / 批量确认 / 批量忽略 / 取消」。选中状态只存在于
 * 本分节内部——结构上无法跨组全选或跨组批量。
 */
export function PendingGroupSection({
  group,
  splitByReadiness = false,
  onOpenCard,
}: PendingGroupSectionProps) {
  const { token } = theme.useToken();
  const auth = useOptionalAuth();
  const isSingleUserMode = auth?.status?.auth_mode === "disabled_local_only";
  const queryClient = useQueryClient();
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const pendingCards = useMemo(
    () => group.items.filter((card) => card.certification === "pending"),
    [group.items],
  );
  const readyKeys = useMemo(
    () =>
      pendingCards
        .filter((card) => card.ready_to_confirm === true)
        .map((card) => card.pending_key ?? card.id),
    [pendingCards],
  );
  const readyKeySet = useMemo(() => new Set(readyKeys), [readyKeys]);
  // 数据刷新后已不再可确认的选中项自动失效
  const validSelectedKeys = useMemo(
    () => selectedKeys.filter((key) => readyKeySet.has(key)),
    [selectedKeys, readyKeySet],
  );
  const selectedKeySet = useMemo(() => new Set(validSelectedKeys), [validSelectedKeys]);
  const selectableCount = Math.min(readyKeys.length, BATCH_LIMIT);

  const batchConfirmMutation = useMutation({
    mutationFn: (pendingKeys: string[]) =>
      apiClient.batchConfirmConcepts({ pending_keys: pendingKeys }),
    onSuccess: async (res) => {
      setSelectedKeys([]);
      if (res.skipped.length === 0) {
        toast.success(`已批量确认保存 ${res.confirmed.length} 个概念`);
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
  const allReadySelected = readyKeys.length > 0 && validSelectedKeys.length === selectableCount;
  const someReadySelected =
    validSelectedKeys.length > 0 && validSelectedKeys.length < selectableCount;

  const handleToggleOne = (pendingKey: string, nextChecked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev.filter((key) => readyKeySet.has(key)));
      if (nextChecked) {
        next.add(pendingKey);
      } else {
        next.delete(pendingKey);
      }
      return [...next];
    });
  };

  const renderRows = (cards: readonly ConceptCard[]) => (
    <div
      className="overflow-hidden rounded-[8px]"
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorBgContainer,
      }}
    >
      {cards.map((card, index) => {
        const key = card.pending_key ?? card.id;
        return (
          <ConceptCompactRow
            key={resolveConceptCardKey(card)}
            card={card}
            selectable
            checked={selectedKeySet.has(key)}
            onToggleSelect={handleToggleOne}
            onOpen={() => onOpenCard(card)}
            busy={busy}
            showDivider={index > 0}
          />
        );
      })}
    </div>
  );

  const renderSubSection = (label: string, cards: readonly ConceptCard[]) => (
    <div data-testid="pending-group-subsection" data-readiness={label}>
      <div className="mb-1 flex items-baseline gap-2">
        <Typography.Text type="secondary" className="micro">
          {label}
        </Typography.Text>
        <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
          {cards.length}
        </span>
      </div>
      {renderRows(cards)}
    </div>
  );

  const readyCards = pendingCards.filter((card) => card.ready_to_confirm === true);
  const notReadyCards = pendingCards.filter((card) => card.ready_to_confirm !== true);

  return (
    <section data-testid="pending-group-section" data-group-key={group.key}>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <Typography.Text type="secondary">{group.label}</Typography.Text>
          <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
            {pendingCards.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Checkbox
            checked={allReadySelected}
            indeterminate={someReadySelected}
            disabled={readyKeys.length === 0 || busy}
            onChange={(e) =>
              setSelectedKeys(e.target.checked ? readyKeys.slice(0, BATCH_LIMIT) : [])
            }
            data-testid="pending-group-select-all"
          >
            全选本组
          </Checkbox>
          {validSelectedKeys.length > 0 ? (
            <PendingGroupBatchActions
              selectedCount={validSelectedKeys.length}
              isSingleUserMode={isSingleUserMode}
              confirmPending={batchConfirmMutation.isPending}
              rejectPending={batchRejectMutation.isPending}
              busy={busy}
              onConfirm={() => batchConfirmMutation.mutate(validSelectedKeys)}
              onReject={() => batchRejectMutation.mutate(validSelectedKeys)}
              onClear={() => setSelectedKeys([])}
            />
          ) : readyKeys.length === 0 ? (
            <Typography.Text type="secondary" className="micro">
              暂无可直接确认的条目，请先点开补全简介与要点
            </Typography.Text>
          ) : null}
        </div>
      </div>

      {splitByReadiness ? (
        <div className="space-y-3">
          {readyCards.length > 0 ? renderSubSection("可直接确认", readyCards) : null}
          {notReadyCards.length > 0 ? renderSubSection("需先补全", notReadyCards) : null}
        </div>
      ) : (
        renderRows(pendingCards)
      )}
    </section>
  );
}
