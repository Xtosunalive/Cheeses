import type { Certification, DocumentSyncStatus, FormatStatus } from "@cheeses/shared";

export interface StatusDisplaySpec {
  label: string;
  dotToken: ConceptStatusDotToken;
  /** ADR-080 零彩底文字档：常态次级灰 / 待操作主文字 / 异常派生深红（对比度由派生 token 保证）。 */
  textTone: "secondary" | "primary" | "error";
}

/**
 * v1.2 状态灯映射单源（ADR-068 ⑧ / 契约 07 §三.8）：列表全链唯一状态表达为
 * 8px 纯色圆点，色值取 antd 功能色 token（不引新色板），文案由 `title` / `aria-label`
 * 承载；状态文字与徽标仅概念详情页保留。
 */
type ConceptStatusDotToken = "colorSuccess" | "colorWarning" | "colorError";

export interface ConceptStatusLightSpec {
  label: string;
  dotToken: ConceptStatusDotToken;
}

type ConceptDisplayStatus = "certified" | "pending" | "invalid";

const CONCEPT_STATUS_LIGHT: Record<ConceptDisplayStatus, ConceptStatusLightSpec> = {
  certified: {
    label: "已确认",
    dotToken: "colorSuccess",
  },
  pending: {
    label: "待确认",
    dotToken: "colorWarning",
  },
  invalid: {
    label: "格式异常",
    dotToken: "colorError",
  },
};

const CONCEPT_STATUS_DISPLAY: Record<ConceptDisplayStatus, StatusDisplaySpec> = {
  certified: {
    label: "已确认",
    dotToken: "colorSuccess",
    textTone: "secondary",
  },
  pending: {
    label: "待确认",
    dotToken: "colorWarning",
    textTone: "primary",
  },
  invalid: {
    label: "格式异常",
    dotToken: "colorError",
    textTone: "error",
  },
};

const DOCUMENT_STATUS_DISPLAY: Record<DocumentSyncStatus, StatusDisplaySpec> = {
  synced: {
    label: "已同步",
    dotToken: "colorSuccess",
    textTone: "secondary",
  },
  drifted: {
    label: "原文有改动",
    dotToken: "colorWarning",
    textTone: "primary",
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

/** 状态灯单源：8px 圆点色（antd 功能色 token 名）与无障碍文案。 */
export function getConceptStatusLightSpec(
  certification: Certification,
  formatStatus: FormatStatus,
): ConceptStatusLightSpec {
  return CONCEPT_STATUS_LIGHT[resolveConceptDisplayStatus(certification, formatStatus)];
}

/** 概念详情页状态徽标（状态文字唯一保留处）。 */
export function getConceptStatusSpec(
  certification: Certification,
  formatStatus: FormatStatus,
): StatusDisplaySpec {
  return CONCEPT_STATUS_DISPLAY[resolveConceptDisplayStatus(certification, formatStatus)];
}

export function getDocumentStatusSpec(status: DocumentSyncStatus): StatusDisplaySpec {
  return DOCUMENT_STATUS_DISPLAY[status];
}
