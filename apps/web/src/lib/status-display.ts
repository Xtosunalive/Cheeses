import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";

export type SemanticTone = "slate" | "indigo" | "grass" | "amber" | "red";

export interface StatusDisplaySpec {
  label: string;
  tone: SemanticTone;
}

export type ConceptDisplayStatus = "certified" | "pending" | "invalid";

export const CONCEPT_STATUS_DISPLAY: Record<ConceptDisplayStatus, StatusDisplaySpec> = {
  certified: {
    label: "已确认",
    tone: "grass",
  },
  pending: {
    label: "待确认",
    tone: "amber",
  },
  invalid: {
    label: "格式异常",
    tone: "red",
  },
};

export const DOCUMENT_STATUS_DISPLAY: Record<DocumentSyncStatus, StatusDisplaySpec> = {
  synced: {
    label: "已同步",
    tone: "grass",
  },
  drifted: {
    label: "原文有改动",
    tone: "amber",
  },
};

export function resolveConceptDisplayStatus(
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

export const TONE_STYLE_VARS: Record<
  SemanticTone,
  {
    bg: string;
    border: string;
    text: string;
  }
> = {
  slate: {
    bg: "var(--slate-3)",
    border: "var(--slate-6)",
    text: "var(--slate-11)",
  },
  indigo: {
    bg: "var(--indigo-3)",
    border: "var(--indigo-6)",
    text: "var(--indigo-11)",
  },
  grass: {
    bg: "var(--grass-3)",
    border: "var(--grass-6)",
    text: "var(--grass-11)",
  },
  amber: {
    bg: "var(--amber-3)",
    border: "var(--amber-6)",
    text: "var(--amber-11)",
  },
  red: {
    bg: "var(--red-3)",
    border: "var(--red-6)",
    text: "var(--red-11)",
  },
};
