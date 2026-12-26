import type { EvidenceFreshnessStatus } from "@cheeses/shared";
import { Tooltip, Typography, theme } from "antd";

export interface FreshnessDotProps {
  readonly freshness?: EvidenceFreshnessStatus;
  /** 仅在详情/浮卡等需文字说明处显式开启；列表项默认纯 6px 状态点零噪声。 */
  readonly showLabel?: boolean;
  readonly testId?: string;
}

/**
 * 概念/证据来源鲜度状态点（v3.11 ADR-133 / UI-R6-01）：
 * - `fresh` 或缺失时返回 `null`（正常概念零噪声）；
 * - `source_changed` 6px 琥珀点 + Tooltip「来源已变更」；
 * - `source_deleted` 6px 红点 + Tooltip「来源已删除」。
 */
export function FreshnessDot({
  freshness,
  showLabel = false,
  testId = "concept-freshness-dot",
}: FreshnessDotProps) {
  const { token } = theme.useToken();
  if (!freshness || freshness === "fresh") {
    return null;
  }

  const isDeleted = freshness === "source_deleted";
  const label = isDeleted ? "来源已删除" : "来源已变更";
  const dotColor = isDeleted ? token.colorError : token.colorWarning;

  const dot = (
    <span
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ background: dotColor }}
      aria-label={label}
      data-testid={testId}
      data-freshness={freshness}
    />
  );

  if (showLabel) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5">
        {dot}
        <Typography.Text
          className="micro"
          style={{ color: isDeleted ? token.colorError : token.colorWarning }}
        >
          {label}
        </Typography.Text>
      </span>
    );
  }

  return <Tooltip title={label}>{dot}</Tooltip>;
}
