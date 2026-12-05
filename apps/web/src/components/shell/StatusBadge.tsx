import {
  getConceptStatusLightSpec,
  getConceptStatusSpec,
  getDocumentStatusSpec,
} from "@/lib/status-display";
import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";
import { Tag, theme } from "antd";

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
    <Tag color={spec.tagColor} style={{ marginInlineEnd: 0 }} data-testid={testId}>
      {spec.label}
    </Tag>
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
    <Tag color={spec.tagColor} style={{ marginInlineEnd: 0 }} data-testid={testId}>
      {spec.label}
    </Tag>
  );
}
