import { formatLocatorLabel } from "@/lib/obsidian";
import { theme } from "antd";
import type { CSSProperties } from "react";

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

/** 从 `L<n>` 形态 locator 解析行号（无法解析时回退 undefined）。 */
export function parseEvidenceLineNo(locator: string): number | undefined {
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export interface EvidenceLineRowProps {
  locator: string;
  excerpt: string;
  /** 提供即渲染为可点击行（与来源证据一致的「点行跳原文」交互）；缺省为只读行。 */
  onClick?: () => void;
  testId?: string;
}

/**
 * 证据行共享组件（v1.4 引用块形态，ADR-075）：左侧 2px 竖线（可点击行取主色淡描边）
 * + 等宽行号 `L<n>` + 纯文本摘录。来源证据与历史关联推荐复用同一交互与视觉，
 * 点击整行即按行号跳转原文（严禁改写原 `.md`）。
 */
export function EvidenceLineRow({
  locator,
  excerpt,
  onClick,
  testId = "evidence-line-row",
}: EvidenceLineRowProps) {
  const { token } = theme.useToken();
  const quoteStyle: CSSProperties = {
    borderLeft: `2px solid ${onClick ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
  };
  const inner = (
    <>
      <span className="shrink-0 font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
        {formatLocatorLabel(locator)}
      </span>
      <span className="min-w-0 flex-1 break-words" style={{ color: token.colorText }}>
        {excerpt}
      </span>
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="flex w-full cursor-pointer items-start gap-2.5 border-0 bg-transparent py-1.5 pl-3 pr-1 text-left"
        style={quoteStyle}
        data-testid={testId}
        data-locator={locator}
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
    >
      {inner}
    </div>
  );
}
