import { getConceptStatusSpec, getDocumentStatusSpec } from "@/lib/status-display";
import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";
import { Badge } from "./Badge";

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
    <Badge tone={spec.tone} data-testid={testId}>
      {spec.label}
    </Badge>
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
    <Badge tone={spec.tone} data-testid={testId}>
      {spec.label}
    </Badge>
  );
}
