import { MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { Button, Spin, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";

/** Shared label/caption styles for concept editor fields (AntD token colors). */
export function useFieldLabelStyle(): CSSProperties {
  const { token } = theme.useToken();
  return { color: token.colorTextSecondary };
}

export function useMutedStyle(): CSSProperties {
  const { token } = theme.useToken();
  return { color: token.colorTextTertiary };
}

export function RequiredMark() {
  const { token } = theme.useToken();
  return (
    <span style={{ color: token.colorError }} aria-hidden="true">
      {" *"}
    </span>
  );
}

export function SummaryFieldHeader({
  inputId,
  length,
  generating,
  showRegenerate,
  onRegenerate,
  disabled,
  regenerateTestId,
}: {
  inputId: string;
  length: number;
  generating?: boolean;
  showRegenerate?: boolean;
  onRegenerate?: () => void;
  disabled?: boolean;
  regenerateTestId?: string;
}) {
  const labelStyle = useFieldLabelStyle();
  const { token } = theme.useToken();
  const overLimit = length > MAX_SUMMARY_LENGTH;

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <label htmlFor={inputId} className="font-medium" style={labelStyle}>
          简介
          <RequiredMark />
        </label>
        {generating ? (
          <span className="inline-flex items-center gap-1.5">
            <Spin size="small" />
            <Typography.Text type="secondary" className="micro">
              生成中…
            </Typography.Text>
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <span
          className="tabular-nums"
          style={{ color: overLimit ? token.colorError : token.colorTextTertiary }}
        >
          {length} / {MAX_SUMMARY_LENGTH} 字
        </span>
        {showRegenerate && onRegenerate ? (
          <Tooltip title="重新生成" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              aria-label="重新生成"
              icon={<RefreshCw />}
              loading={generating}
              disabled={disabled}
              onClick={onRegenerate}
              data-testid={regenerateTestId}
            />
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}
