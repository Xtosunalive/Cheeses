import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { resolveEffectiveLocator } from "@/lib/locator-label";
import { formatLocatorLabel } from "@/lib/obsidian";
import type { EvidenceRef, EvidenceWithStatus } from "@cheeses/shared";
import { Button, Empty, Input, Modal, Spin, Tooltip, Typography, theme } from "antd";
import { Trash2 } from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import {
  MAX_PICKER_VISIBLE_LINES,
  type SelectableSourceLine,
  extractSelectableSourceLines,
} from "./evidence-drift-projection";

/**
 * 概念详情瓦片底样式（历史关联推荐 / 候选关系审核行共用的唯一表达）。
 * v1.4（ADR-075）起来源证据与关联推荐行升级为引用块形态，瓦片底仅保留给
 * 需要操作按钮的复合行（候选关系确认 / 忽略、反向唤醒采纳）。
 */
export function useDetailTileStyle(): CSSProperties {
  const { token } = theme.useToken();
  return {
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: 6,
  };
}

/** 来源证据稳定标识键（document_id + locator + excerpt，与服务端对齐）。 */
export function evidenceKey(ev: EvidenceRef): string {
  return JSON.stringify([ev.document_id, ev.locator, ev.excerpt]);
}

export interface EvidenceLineRowProps {
  locator: string;
  /**
   * v3.14（ADR-134 / UI-R5-01）：读时唯一锚定出的新行号。提供且可解析时行首展示
   * 「第 N 行（初始位置：第 M 行）」并把 `data-line-no` 指向新行；缺省沿用 `L<n>` 形态。
   */
  resolvedLocator?: string;
  excerpt: string;
  /** 提供即渲染为可点击行（与来源证据一致的「点行跳原文」交互）；缺省为只读行。 */
  onClick?: () => void;
  /** 可选行尾动作（如编辑/待确认转正时的移除出处按钮），与主点击区物理隔离避免嵌套 button。 */
  action?: ReactNode;
  testId?: string;
}

/**
 * 证据行共享组件（v1.4 引用块形态，ADR-075）：左侧 2px 竖线（可点击行取主色淡描边）
 * + 等宽行号 `L<n>` + 纯文本摘录。来源证据与历史关联推荐复用同一交互与视觉，
 * 点击整行即按行号跳转原文（严禁改写原 `.md`）。
 */
export function EvidenceLineRow({
  locator,
  resolvedLocator,
  excerpt,
  onClick,
  action,
  testId = "evidence-line-row",
}: EvidenceLineRowProps) {
  const { token } = theme.useToken();
  const effective = resolveEffectiveLocator({ locator, resolved_locator: resolvedLocator });
  const locatorLabel = effective.label || formatLocatorLabel(locator);
  const quoteStyle: CSSProperties = {
    borderLeft: `2px solid ${onClick ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
  };
  const inner = (
    <>
      <span className="shrink-0 font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
        {locatorLabel}
      </span>
      <span className="min-w-0 flex-1 break-words" style={{ color: token.colorText }}>
        {excerpt}
      </span>
    </>
  );
  if (action) {
    return (
      <div
        className="flex items-start gap-2 py-1.5 pl-3 pr-1"
        style={quoteStyle}
        data-testid={testId}
        data-locator={locator}
        data-line-no={effective.lineNo}
      >
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 border-0 bg-transparent p-0 text-left"
          >
            {inner}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2.5">{inner}</div>
        )}
        <div className="shrink-0">{action}</div>
      </div>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="flex w-full cursor-pointer items-start gap-2.5 border-0 bg-transparent py-1.5 pl-3 pr-1 text-left"
        style={quoteStyle}
        data-testid={testId}
        data-locator={locator}
        data-line-no={effective.lineNo}
      >
        {inner}
      </button>
    );
  }
  return (
    <div
      className="flex items-start gap-2.5 py-1.5 pl-3 pr-1"
      style={quoteStyle}
      data-testid={testId}
      data-locator={locator}
      data-line-no={effective.lineNo}
    >
      {inner}
    </div>
  );
}

export function RemoveEvidenceButton({
  evidence,
  ev,
  minimum,
  disabled,
  onRemove,
}: {
  evidence: EvidenceWithStatus[];
  ev: EvidenceWithStatus;
  minimum: number;
  disabled: boolean;
  onRemove: (ev: EvidenceWithStatus) => void;
}) {
  const duplicate = evidence.filter((item) => evidenceKey(item) === evidenceKey(ev)).length !== 1;
  const reachedMin = evidence.length <= minimum;
  return (
    <Tooltip
      title={
        duplicate
          ? "存在完全相同的出处，无法单独移除"
          : reachedMin
            ? `至少保留 ${minimum} 条来源证据`
            : "移除此出处"
      }
      trigger={["hover", "focus"]}
    >
      <Button
        type="text"
        size="small"
        icon={<Trash2 />}
        disabled={disabled || duplicate || reachedMin}
        onClick={() => onRemove(ev)}
        aria-label={`移除出处 ${formatLocatorLabel(ev.locator)}`}
        data-testid="btn-remove-evidence"
        data-locator={ev.locator}
      />
    </Tooltip>
  );
}

/** 来源变更重定位行选择弹窗（#325）：只读拉取目标文档正文非空行，支持关键词/行号检索并标注原行。 */
export function EvidenceLinePickerModal({
  open,
  documentLabel,
  originalLocator,
  selectedLocator,
  markdown,
  loading,
  error,
  onRetry,
  onSelect,
  onClose,
}: {
  readonly open: boolean;
  readonly documentLabel: string;
  readonly originalLocator: string;
  readonly selectedLocator: string | null;
  readonly markdown: string | null;
  readonly loading: boolean;
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly onSelect: (line: SelectableSourceLine) => void;
  readonly onClose: () => void;
}) {
  const { token } = theme.useToken();
  const [query, setQuery] = useState("");
  const { items, totalMatched } = useMemo(
    () =>
      markdown === null
        ? { items: [], totalMatched: 0 }
        : extractSelectableSourceLines(markdown, query),
    [markdown, query],
  );

  const handleClose = () => {
    setQuery("");
    onClose();
  };

  const handleSelect = (line: SelectableSourceLine) => {
    setQuery("");
    onSelect(line);
  };

  return (
    <Modal
      open={open}
      title={`重新定位来源行（${documentLabel}）`}
      onCancel={handleClose}
      footer={null}
      width={680}
      destroyOnHidden
    >
      <div className="space-y-3" data-testid="evidence-line-picker-modal">
        <Input
          allowClear
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索原文关键词或行号（例如 L12）"
          aria-label="搜索原文行"
          data-testid="evidence-line-picker-search"
        />
        {loading ? (
          <div className="flex justify-center py-10" data-testid="evidence-line-picker-loading">
            <Spin />
          </div>
        ) : error ? (
          <QueryErrorState
            error={error}
            onRetry={onRetry}
            compact
            testId="evidence-line-picker-error"
          />
        ) : items.length === 0 ? (
          <Empty
            description={query.trim() ? "没有匹配的原文行" : "当前来源文档暂无可选文本行"}
            data-testid="evidence-line-picker-empty"
          />
        ) : (
          <>
            <div
              className="max-h-96 divide-y overflow-y-auto rounded-[6px]"
              style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              data-testid="evidence-line-picker-list"
            >
              {items.map((line) => {
                const isSelected = selectedLocator === line.locator;
                const isOriginal = originalLocator === line.locator;
                return (
                  <button
                    key={line.locator}
                    type="button"
                    onClick={() => handleSelect(line)}
                    className="flex w-full cursor-pointer items-start gap-2.5 border-0 px-3 py-2 text-left transition-colors"
                    style={{
                      background: isSelected ? token.colorFillSecondary : token.colorBgContainer,
                      color: token.colorText,
                    }}
                    data-testid={`evidence-line-option-${line.locator}`}
                  >
                    <span
                      className="w-12 shrink-0 tabular-nums"
                      style={{ color: token.colorTextTertiary }}
                    >
                      {line.locator}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {line.text}
                    </span>
                    {isOriginal ? (
                      <span className="micro shrink-0" style={{ color: token.colorTextTertiary }}>
                        原行
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {totalMatched > MAX_PICKER_VISIBLE_LINES ? (
              <Typography.Text type="secondary" className="micro block">
                共匹配 {totalMatched} 行，当前仅展示前 {MAX_PICKER_VISIBLE_LINES}{" "}
                行，请输入关键词缩小范围。
              </Typography.Text>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
