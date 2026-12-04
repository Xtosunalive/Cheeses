import { ApiClientError } from "@/lib/api-client";
import { Button, Typography, theme } from "antd";
import type { CSSProperties } from "react";

export interface QueryErrorStateProps {
  error: unknown;
  /** 就近重试回调（AC-R7-07 四态铁律：绝不伪装「暂无数据」，也不误导「点击顶栏重试」）。 */
  onRetry: () => void;
  /** 紧凑型适配侧栏 / 抽屉 / 卡片内嵌。 */
  compact?: boolean;
  /** 额外的次级动作（如「返回上一页」）。 */
  extraAction?: { label: string; onClick: () => void };
  retryLabel?: string;
  testId?: string;
}

function describeError(error: unknown): { title: string; remediation?: string } {
  if (error instanceof ApiClientError) {
    if (error.status === 404) {
      return {
        title: error.message || "对象不存在或已被移除。",
        remediation: error.remediation,
      };
    }
    return { title: error.message, remediation: error.remediation };
  }
  return { title: error instanceof Error ? error.message : "请求失败，请重试。" };
}

/**
 * 诚实四态之「请求失败」统一态（AC-R7-07 / 契约 07 §三.3）：
 * 识别 `ApiClientError` 展示 message 与 remediation，并附就近「重试」按钮。
 * 保留旧数据继续展示的调用方应自行叠加「内容可能非最新」标注。
 */
export function QueryErrorState({
  error,
  onRetry,
  compact = false,
  extraAction,
  retryLabel = "重试",
  testId = "query-error-state",
}: QueryErrorStateProps) {
  const { token } = theme.useToken();
  const { title, remediation } = describeError(error);

  const frameStyle: CSSProperties = compact
    ? {
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
      }
    : {};

  return (
    <div
      className={compact ? "px-3 py-2.5" : "mx-auto max-w-[440px] py-8 text-center"}
      style={frameStyle}
      data-testid={testId}
    >
      <Typography.Paragraph className="mb-1!" style={{ color: token.colorText }}>
        {title}
      </Typography.Paragraph>
      {remediation ? (
        <Typography.Text type="secondary" className={compact ? "mb-2! block" : "mb-2! block"}>
          {remediation}
        </Typography.Text>
      ) : null}
      <div
        className={compact ? "flex items-center gap-2" : "flex items-center justify-center gap-2"}
      >
        <Button size="small" onClick={onRetry} data-testid={`${testId}-retry`}>
          {retryLabel}
        </Button>
        {extraAction ? (
          <Button size="small" type="link" onClick={extraAction.onClick}>
            {extraAction.label}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
