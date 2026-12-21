import type { EvidenceGroupPreview } from "./mock-related-evidence";

/**
 * v3.7 相关证据区样稿的虚构证据组（ADR-101 预览）。当前原段是《批量导入回执》第 6–14 行，
 * A 处每组都含一条当前原段成员。主线案例：原始运行没有执行用例，后来复核更正，复验通过。
 */

export const CORRECTION_GROUP: EvidenceGroupPreview = {
  id: "g-import-tests",
  topic: "批量导入校验用例的执行证据",
  state: { kind: "status", status: "valid" },
  gaps: [
    {
      text: "批量导入回执（2026-12-15）记录的原始运行没有执行用例，不能作为通过证据",
      involves: [1],
    },
  ],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "导入校验 12 项用例全部通过，可以进入下一步。",
      startLine: 6,
      endLine: 6,
      isCurrent: true,
      relations: [{ kind: "corrected_by", ref: 2, status: "structurally_valid" }],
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
      relations: [{ kind: "corrects", ref: 1, status: "structurally_valid" }],
    },
    {
      seq: 3,
      documentTitle: "导入复验记录",
      date: "2026-12-17",
      quote: "补齐用例清单后重新运行，12 项用例全部执行，12 项通过，运行日志已附在本文末尾。",
      startLine: 4,
      endLine: 4,
      isCurrent: false,
      relations: [
        { kind: "retest", ref: 1, status: "structurally_valid" },
        // 程序核对未通过的事件不显示（确认包 E9）。
        { kind: "corrects", ref: 1, status: "rejected" },
      ],
    },
  ],
};

export const REVIEW_GROUP: EvidenceGroupPreview = {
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
      documentTitle: "导入复核记录",
      date: "2026-12-16",
      quote: "复核建议先观察一周，再决定是否调整阈值。",
      startLine: 14,
      endLine: 14,
      isCurrent: false,
      relations: [{ kind: "supplements", ref: 1, status: "needs_review" }],
    },
    {
      seq: 3,
      documentTitle: "导入复验记录",
      date: "2026-12-17",
      quote: "复验时单批最长 41 秒，阈值是否放宽到 60 秒还没有结论。",
      startLine: 8,
      endLine: 8,
      isCurrent: false,
      relations: [{ kind: "conflicts", ref: 1, status: "proposed" }],
    },
  ],
};

/** 第 2 条对当前读者不可见：主题回退为「相关原句」，指向它的标签与缺口都不显示（确认包 E14）。 */
export const HIDDEN_MEMBER_GROUP: EvidenceGroupPreview = {
  id: "g-night-duty",
  topic: "夜间导入失败由谁补写回执",
  state: { kind: "status", status: "valid" },
  gaps: [{ text: "人事排班表（2026-12-12）没有写明夜间由谁补写回执", involves: [2] }],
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
      documentTitle: "人事排班表",
      date: "2026-12-12",
      quote: "夜间值班安排另行通知。",
      startLine: 3,
      endLine: 3,
      isCurrent: false,
      relations: [],
      hiddenFromReader: true,
    },
    {
      seq: 3,
      documentTitle: "导入交接记录",
      date: "2026-12-16",
      quote: "夜间导入失败由当班人当晚补写回执，第二天早会复述。",
      startLine: 5,
      endLine: 5,
      isCurrent: false,
      relations: [
        { kind: "supplements", ref: 1, status: "structurally_valid" },
        { kind: "corrects", ref: 2, status: "structurally_valid" },
      ],
    },
  ],
};

export const PENDING_GROUP: EvidenceGroupPreview = {
  id: "g-old-script",
  topic: null,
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

export const STALE_REWRITTEN_GROUP: EvidenceGroupPreview = {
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
      relations: [{ kind: "supplements", ref: 1, status: "structurally_valid" }],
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
      relations: [{ kind: "retest", ref: 1, status: "structurally_valid" }],
      locationLost: true,
    },
  ],
};

export const STALE_DELETED_GROUP: EvidenceGroupPreview = {
  id: "g-rollback",
  topic: "导入失败的回滚步骤",
  state: { kind: "status", status: "stale", staleReason: "已删除" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "回滚时先停导入任务，再恢复上一版目录。",
      startLine: 13,
      endLine: 13,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "导入回滚说明",
      date: "2026-12-14",
      quote: "回滚前先导出当天的导入清单，便于事后核对。",
      startLine: 4,
      endLine: 4,
      isCurrent: false,
      relations: [{ kind: "supplements", ref: 1, status: "structurally_valid" }],
      sourceGone: "deleted",
    },
  ],
};

export const STALE_EXCLUDED_GROUP: EvidenceGroupPreview = {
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

export const STALE_UNREADABLE_GROUP: EvidenceGroupPreview = {
  id: "g-log-retention",
  topic: "导入日志保留多久",
  state: { kind: "status", status: "stale", staleReason: "读取权限已撤销" },
  gaps: [],
  members: [
    {
      seq: 1,
      documentTitle: "批量导入回执",
      date: "2026-12-15",
      quote: "导入日志保留 30 天，到期自动清理。",
      startLine: 14,
      endLine: 14,
      isCurrent: true,
      relations: [],
    },
    {
      seq: 2,
      documentTitle: "运维值班手册",
      date: "2026-12-11",
      quote: "导入日志按季度归档，不做自动清理。",
      startLine: 22,
      endLine: 22,
      isCurrent: false,
      relations: [{ kind: "conflicts", ref: 1, status: "structurally_valid" }],
      sourceGone: "unreadable",
    },
  ],
};

export const INVALID_GROUP: EvidenceGroupPreview = {
  id: "g-encoding",
  topic: null,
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

export const NO_AI_GROUP: EvidenceGroupPreview = {
  id: "g-contact",
  topic: null,
  state: { kind: "analysis", label: "未分析，无 AI 授权", reason: "所在知识域未允许 AI 处理" },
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
