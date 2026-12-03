import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";

/** AntD preset Tag/Badge colors used for status display (ADR-037). */
type StatusTagColor = "success" | "warning" | "error" | "processing" | "default";

export interface StatusDisplaySpec {
  label: string;
  tagColor: StatusTagColor;
}

type ConceptDisplayStatus = "certified" | "pending" | "invalid";

const CONCEPT_STATUS_DISPLAY: Record<ConceptDisplayStatus, StatusDisplaySpec> = {
  certified: {
    label: "已确认",
    tagColor: "success",
  },
  pending: {
    label: "待确认",
    tagColor: "warning",
  },
  invalid: {
    label: "格式异常",
    tagColor: "error",
  },
};

const DOCUMENT_STATUS_DISPLAY: Record<DocumentSyncStatus, StatusDisplaySpec> = {
  synced: {
    label: "已同步",
    tagColor: "success",
  },
  drifted: {
    label: "原文有改动",
    tagColor: "warning",
  },
};

function resolveConceptDisplayStatus(
  certification: Certification,
  formatStatus: FormatStatus,
): ConceptDisplayStatus {
  if (formatStatus === "invalid") {
    return "invalid";
  }
  return certification === "certified" ? "certified" : "pending";
}

export function getConceptStatusSpec(
  certification: Certification,
  formatStatus: FormatStatus,
): StatusDisplaySpec {
  return CONCEPT_STATUS_DISPLAY[resolveConceptDisplayStatus(certification, formatStatus)];
}

export function getDocumentStatusSpec(status: DocumentSyncStatus): StatusDisplaySpec {
  return DOCUMENT_STATUS_DISPLAY[status];
}
