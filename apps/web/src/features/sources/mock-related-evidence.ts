import type { EvidenceGroupStatus } from "@/components/shell/StatusBadge";
import {
  CORRECTION_GROUP,
  HIDDEN_MEMBER_GROUP,
  INVALID_GROUP,
  NO_AI_GROUP,
  PENDING_GROUP,
  REVIEW_GROUP,
  STALE_DELETED_GROUP,
  STALE_EXCLUDED_GROUP,
  STALE_REWRITTEN_GROUP,
  STALE_UNREADABLE_GROUP,
} from "./mock-related-evidence-groups";

/**
 * v3.7 相关证据区样稿占位数据的类型与场景（ADR-101 预览，不接后端、不进 main）。
 * 场景由浏览器本地存储 `cheeses.preview.evidence` 切换，取值见 EVIDENCE_PREVIEW_SCENARIOS。
 */

/** 事件状态（确认包 E9）：structurally_valid 正常显示，proposed 与 needs_review 加「待核对」，rejected 不显示。 */
type EvidenceEventStatus = "structurally_valid" | "proposed" | "needs_review" | "rejected";

export type EvidenceRelation =
  | {
      kind: "corrected_by" | "corrects" | "supplements" | "conflicts";
      ref: number;
      status: EvidenceEventStatus;
    }
  | { kind: "retest"; status: EvidenceEventStatus };

export interface EvidenceMemberPreview {
  seq: number;
  documentTitle: string;
  date: string | null;
  quote: string;
  startLine: number;
  endLine: number;
  /** 当前原段（A 处标「本段」）。B 处按文档名判定「本文」，见 PREVIEW_CURRENT_DOCUMENT。 */
  isCurrent: boolean;
  relations: EvidenceRelation[];
  /** 当前读者无权读取该成员（确认包 E14）：不计数、不编号，指向它的标签与缺口都不显示。 */
  hiddenFromReader?: boolean;
  /** 原句不属于当前源版本（确认包 E12）。 */
  historical?: boolean;
  /** 所在目录已排除，片段原文已删除，只剩哈希与序号（ADR-120）。 */
  snippetDeleted?: boolean;
  /** 原文定位已失效（确认包 E10）。 */
  locationLost?: boolean;
  /** 原文已删除或本机读取权限已撤销，不提供回原文（确认包 E10、E11）。 */
  sourceGone?: "deleted" | "unreadable";
}

/** 缺口用文档名加日期指代成员，`involves` 记录涉及的成员序号，含不可见成员时整条不显示。 */
interface EvidenceGap {
  text: string;
  involves: number[];
}

type EvidenceGroupState =
  | { kind: "status"; status: EvidenceGroupStatus; staleReason?: string }
  | { kind: "analysis"; label: "待分析" | "无效" | "未分析，无 AI 授权"; reason: string };

export interface EvidenceGroupPreview {
  id: string;
  /** 模型提出的组主题。分析状态组没有经过核对的模型输出，为 null。 */
  topic: string | null;
  state: EvidenceGroupState;
  gaps: EvidenceGap[];
  members: EvidenceMemberPreview[];
}

/** 样稿里 A 处原段与 B 处文档都取这篇虚构回执。 */
export const PREVIEW_CURRENT_DOCUMENT = "批量导入回执";

const EVIDENCE_PREVIEW_SCENARIOS = [
  "valid",
  "review",
  "stale",
  "analysis",
  "loading",
  "error",
  "empty",
] as const;
export type EvidencePreviewScenario = (typeof EVIDENCE_PREVIEW_SCENARIOS)[number];

export const EVIDENCE_PREVIEW_GROUPS: Record<
  "valid" | "review" | "stale" | "analysis" | "empty",
  EvidenceGroupPreview[]
> = {
  valid: [CORRECTION_GROUP, REVIEW_GROUP, PENDING_GROUP, STALE_REWRITTEN_GROUP],
  review: [REVIEW_GROUP, HIDDEN_MEMBER_GROUP],
  stale: [STALE_REWRITTEN_GROUP, STALE_DELETED_GROUP, STALE_EXCLUDED_GROUP, STALE_UNREADABLE_GROUP],
  analysis: [PENDING_GROUP, NO_AI_GROUP, INVALID_GROUP],
  empty: [],
};

export function readEvidencePreviewScenario(): EvidencePreviewScenario {
  const stored = window.localStorage.getItem("cheeses.preview.evidence");
  return EVIDENCE_PREVIEW_SCENARIOS.find((item) => item === stored) ?? "valid";
}

/** A 处位置对照稿（确认包 S10）：`after-meta` 时证据区放在原段元信息之后、Obsidian 按钮之前。 */
export function readEvidencePreviewPlacement(): "below-actions" | "after-meta" {
  return window.localStorage.getItem("cheeses.preview.evidence-placement") === "after-meta"
    ? "after-meta"
    : "below-actions";
}
