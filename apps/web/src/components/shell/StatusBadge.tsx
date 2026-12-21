import {
  getConceptStatusLightSpec,
  getConceptStatusSpec,
  getDocumentStatusSpec,
} from "@/lib/status-display";
import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";
import { Tooltip, theme } from "antd";
import type { ReactNode } from "react";

type StatusDotToken = "colorSuccess" | "colorWarning" | "colorError";
type StatusTextTone = "secondary" | "primary" | "error";

/**
 * ADR-080 零彩底状态徽章唯一形态：6px 柔和功能色点 + 语义文字（常态次级灰 /
 * 待操作主文字 / 异常派生深红），无底色无边框——正常行安静退到背景，仅靠点做呼吸点缀。
 */
function StatusLight({
  dotToken,
  textTone,
  label,
  testId,
}: {
  dotToken: StatusDotToken;
  textTone: StatusTextTone;
  label: string;
  testId?: string;
}): ReactNode {
  const { token } = theme.useToken();
  const textColor =
    textTone === "secondary"
      ? token.colorTextSecondary
      : textTone === "error"
        ? token.colorErrorText
        : token.colorText;
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: token[dotToken] }}
      />
      <span style={{ color: textColor }}>{label}</span>
    </span>
  );
}

export function ConceptStatusBadge({
  certification,
  formatStatus,
  testId,
}: {
  certification: Certification;
  formatStatus: FormatStatus;
  testId?: string;
}) {
  const spec = getConceptStatusSpec(certification, formatStatus);
  return (
    <StatusLight
      dotToken={spec.dotToken}
      textTone={spec.textTone}
      label={spec.label}
      testId={testId}
    />
  );
}

/**
 * v1.2 状态灯（ADR-068 ⑧ / 契约 07 §三.8）：列表全链唯一状态表达 —— 8px 纯色圆点，
 * 色值取 antd 功能色 token，文案由 `title` / `aria-label` 承载（无状态文字与徽标）。
 */
export function ConceptStatusDot({
  certification,
  formatStatus,
  testId,
}: {
  certification: Certification;
  formatStatus: FormatStatus;
  testId?: string;
}) {
  const { token } = theme.useToken();
  const spec = getConceptStatusLightSpec(certification, formatStatus);
  return (
    <span
      role="img"
      aria-label={spec.label}
      title={spec.label}
      className="h-2 w-2 inline-block shrink-0 rounded-full"
      style={{ backgroundColor: token[spec.dotToken] }}
      data-testid={testId}
    />
  );
}

export function DocumentStatusBadge({
  status,
  testId,
}: {
  status: DocumentSyncStatus;
  testId?: string;
}) {
  const spec = getDocumentStatusSpec(status);
  return (
    <StatusLight
      dotToken={spec.dotToken}
      textTone={spec.textTone}
      label={spec.label}
      testId={testId}
    />
  );
}

export type EvidenceGroupStatus = "valid" | "needs_review" | "stale";

const EVIDENCE_GROUP_STATUS_SPEC: Record<
  EvidenceGroupStatus,
  { dotToken: StatusDotToken; textTone: StatusTextTone; label: string }
> = {
  valid: { dotToken: "colorSuccess", textTone: "secondary", label: "有效" },
  needs_review: { dotToken: "colorWarning", textTone: "primary", label: "待核对" },
  stale: { dotToken: "colorError", textTone: "secondary", label: "已失效" },
};

/** v3.7 相关证据区组状态（契约 07 E5）：沿用 6px 功能色点 + 中性文字，三值固定。 */
export function EvidenceGroupStatusBadge({
  status,
  testId,
}: {
  status: EvidenceGroupStatus;
  testId?: string;
}) {
  const spec = EVIDENCE_GROUP_STATUS_SPEC[status];
  return (
    <StatusLight
      dotToken={spec.dotToken}
      textTone={spec.textTone}
      label={spec.label}
      testId={testId}
    />
  );
}

/**
 * 全站唯一 PII 只读标记（ADR-080 / ADR-084）：6px 琥珀点 + 中性极浅灰胶囊，零彩底；
 * 统一用于概念详情、待确认概念、文档详情、概念小卡与紧凑行列表，替代旧黄底 Tag 与洋红点。
 */
export function PiiBadge({
  tooltip = "来源文档含敏感信息（系统只读标记）",
  testId,
}: {
  tooltip?: string;
  testId?: string;
}) {
  const { token } = theme.useToken();
  return (
    <Tooltip title={tooltip}>
      <span
        className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 micro"
        style={{
          background: token.colorFillQuaternary,
          color: token.colorTextSecondary,
        }}
        aria-label={tooltip}
        data-testid={testId}
      >
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full"
          style={{ background: token.colorWarning }}
        />
        PII
      </span>
    </Tooltip>
  );
}
