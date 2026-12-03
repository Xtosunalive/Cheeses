import { getConceptStatusSpec, getDocumentStatusSpec } from "@/lib/status-display";
import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";
import { Tag } from "antd";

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
