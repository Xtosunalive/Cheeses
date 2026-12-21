import type { EvidenceGroupStatus } from "@/components/shell/StatusBadge";

/**
 * v3.7 相关证据区样稿占位数据（ADR-101 预览，不接后端、不进 main）。
 * 全部为虚构样例：一次批量导入的校验用例，原始运行没有执行用例，后来复核更正并复验通过。
 * 场景由浏览器本地存储 `cheeses.preview.evidence` 切换，取值见 EVIDENCE_PREVIEW_SCENARIOS。
 */

export type EvidenceRelation =
  | { kind: "corrected_by"; ref: number }
  | { kind: "corrects"; ref: number }
  | { kind: "supplements"; ref: number }
  | { kind: "conflicts"; ref: number }
  | { kind: "retest" };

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
  /** 原句不属于当前源版本（确认包 E12）。 */
  historical?: boolean;
  /** 所在目录已排除，片段原文已删除，只剩哈希与序号（ADR-120）。 */
  snippetDeleted?: boolean;
  /** 原文定位已失效（确认包 E10）。 */
  locationLost?: boolean;
}

type EvidenceGroupState =
  | { kind: "status"; status: EvidenceGroupStatus; staleReason?: string }
  | { kind: "analysis"; label: "待分析" | "无效" | "未分析，无 AI 授权"; reason: string };

export interface EvidenceGroupPreview {
  id: string;
  topic: string | null;
  state: EvidenceGroupState;
  gaps: string[];
  members: EvidenceMemberPreview[];
}

/** 样稿里 A 处原段与 B 处文档都取这篇虚构回执。 */
export const PREVIEW_CURRENT_DOCUMENT = "批量导入回执";

const EVIDENCE_PREVIEW_SCENARIOS = [
  "valid",
  "stale",
  "analysis",
  "loading",
  "error",
  "empty",
] as const;
export type EvidencePreviewScenario = (typeof EVIDENCE_PREVIEW_SCENARIOS)[number];

const CORRECTION_GROUP: EvidenceGroupPreview = {
  id: "g-import-tests",
  topic: "批量导入校验用例的执行证据",
  state: { kind: "status", status: "valid" },
  gaps: ["第 1 条的原始运行没有执行用例，不能作为通过证据"],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "导入校验 12 项用例全部通过，可以进入下一步。",
      startLine: 6,
      endLine: 6,
      isCurrent: true,
      relations: [{ kind: "corrected_by", ref: 2 }],
    },
    {
      seq: 2,
      documentTitle: "导入复核记录",
      date: "2026-12-16",
      quote:
        "核对运行日志发现原始运行加载的是空用例清单，12 项一项都没有执行，回执里的“全部通过”不成立。",
      startLine: 9,
      endLine: 10,
      isCurrent: false,
      relations: [{ kind: "corrects", ref: 1 }],
    },
    {
      seq: 3,
      documentTitle: "导入复验记录",
      date: "2026-12-17",
      quote: "补齐用例清单后重新运行，12 项用例全部执行，12 项通过，运行日志已附在本文末尾。",
      startLine: 4,
      endLine: 4,
      isCurrent: false,
      relations: [{ kind: "retest" }],
    },
  ],
};

const REVIEW_GROUP: EvidenceGroupPreview = {
  id: "g-timeout",
  topic: "导入超时阈值的调整",
  state: { kind: "status", status: "needs_review" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "单批超时阈值暂定 30 秒。",
      startLine: 7,
      endLine: 7,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "导入复验记录",
      date: "2026-12-17",
      quote: "复验时单批最长 41 秒，阈值是否放宽到 60 秒还没有结论。",
      startLine: 8,
      endLine: 8,
      isCurrent: false,
      relations: [{ kind: "conflicts", ref: 1 }],
    },
  ],
};

const PENDING_GROUP: EvidenceGroupPreview = {
  id: "g-old-script",
  topic: "旧版导入脚本是否保留",
  state: { kind: "analysis", label: "待分析", reason: "等待内置 AI 分析" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "旧版导入脚本先保留一周，确认新流程稳定后再下线。",
      startLine: 8,
      endLine: 8,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "导入复核记录",
      date: "2026-12-16",
      quote: "旧脚本仍被夜间任务调用，下线前要先改调度。",
      startLine: 18,
      endLine: 18,
      isCurrent: false,
      relations: [],
    },
  ],
};

const STALE_REWRITTEN_GROUP: EvidenceGroupPreview = {
  id: "g-dir-layout",
  topic: "导入目录结构约定",
  state: { kind: "status", status: "stale", staleReason: "已改写" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "待导入文件统一放在 inbox 目录，按日期建子目录。",
      startLine: 9,
      endLine: 9,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "导入复核记录",
      date: "2026-12-16",
      quote: "复核时发现日期子目录要补零，统一写成 2026-12-05 这样的格式。",
      startLine: 12,
      endLine: 12,
      isCurrent: false,
      relations: [{ kind: "supplements", ref: 1 }],
      historical: true,
    },
    {
      seq: 3,
      documentTitle: "导入复验记录",
      date: "2026-12-17",
      quote: "复验时按日期子目录取件，没有漏件。",
      startLine: 6,
      endLine: 6,
      isCurrent: false,
      relations: [{ kind: "retest" }],
      locationLost: true,
    },
  ],
};

const STALE_EXCLUDED_GROUP: EvidenceGroupPreview = {
  id: "g-sample-data",
  topic: "临时样例数据放在哪里",
  state: { kind: "status", status: "stale", staleReason: "所在目录已排除" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "样例数据说明",
      date: "2026-12-14",
      quote: "",
      startLine: 2,
      endLine: 2,
      isCurrent: false,
      relations: [],
      snippetDeleted: true,
    },
    {
      seq: 2,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "样例数据只用于本次导入演练，演练结束后删除。",
      startLine: 12,
      endLine: 12,
      isCurrent: true,
      relations: [],
    },
  ],
};

const INVALID_GROUP: EvidenceGroupPreview = {
  id: "g-encoding",
  topic: "导入文件的编码要求",
  state: { kind: "analysis", label: "无效", reason: "剔除后不足 2 条原句" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "导入文件一律使用 UTF-8 编码。",
      startLine: 10,
      endLine: 10,
      isCurrent: true,
      relations: [],
    },
  ],
};

const NO_AI_GROUP: EvidenceGroupPreview = {
  id: "g-contact",
  topic: null,
  state: {
    kind: "analysis",
    label: "未分析，无 AI 授权",
    reason: "所在知识域未允许 AI 处理",
  },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "导入失败时先在值班群里同步，再补写回执。",
      startLine: 11,
      endLine: 11,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "值班约定",
      date: null,
      quote: "值班期间的导入失败由当班人补写回执。",
      startLine: 5,
      endLine: 5,
      isCurrent: false,
      relations: [],
    },
  ],
};

/** 已按确认包 E4 排好序：有效、待核对、待分析、「未分析，无 AI 授权」、无效、已失效。 */
export const EVIDENCE_PREVIEW_GROUPS: Record<
  "valid" | "stale" | "analysis" | "empty",
  EvidenceGroupPreview[]
> = {
  valid: [CORRECTION_GROUP, REVIEW_GROUP, PENDING_GROUP, STALE_REWRITTEN_GROUP],
  stale: [STALE_REWRITTEN_GROUP, STALE_EXCLUDED_GROUP],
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
