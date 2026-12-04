import { formatLocatorLabel } from "@/lib/obsidian";
import { Tag, theme } from "antd";
import type { CSSProperties } from "react";

/**
 * 概念详情瓦片底样式（来源证据 / 历史关联推荐 / 读区共用的唯一表达）。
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
 * 证据行共享组件：`L<n>` 行号徽标 + 摘录。来源证据与历史关联推荐复用同一交互与视觉，
 * 点击整行即按行号跳转原文（严禁改写原 `.md`）。
 */
export function EvidenceLineRow({
  locator,
  excerpt,
  onClick,
  testId = "evidence-line-row",
}: EvidenceLineRowProps) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const inner = (
    <>
      <Tag
        color={onClick ? "processing" : "default"}
        className="shrink-0 font-mono tabular-nums"
        style={{ marginInlineEnd: 0 }}
      >
        {formatLocatorLabel(locator)}
      </Tag>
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
        className="flex w-full cursor-pointer items-start gap-2.5 rounded-[6px] border-0 px-2.5 py-2 text-left transition-colors"
        style={tileStyle}
        data-testid={testId}
        data-locator={locator}
      >
        {inner}
      </button>
    );
  }
  return (
    <div
      className="flex items-start gap-2.5 rounded-[6px] px-2.5 py-2"
      style={tileStyle}
      data-testid={testId}
      data-locator={locator}
    >
      {inner}
    </div>
  );
}
