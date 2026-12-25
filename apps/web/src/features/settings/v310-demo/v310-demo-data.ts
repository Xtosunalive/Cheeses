export interface DemoPassageCard {
  readonly id: string;
  readonly docTitle: string;
  readonly relativePath: string;
  readonly lineRange: string;
  readonly routeLabel: "精准匹配" | "语义补全";
  readonly excerpt: string;
  readonly summaryState: "ready" | "generating" | "failed" | "excluded";
  readonly l0?: string;
  readonly l1Facts?: readonly string[];
  readonly errorText?: string;
}

export const DEMO_SEARCH_PASSAGES: readonly DemoPassageCard[] = [
  {
    id: "p-cache-hit",
    docTitle: "排练厅出票复查记录",
    relativePath: "运维笔记/排练厅出票复查记录.md",
    lineRange: "L12–L18",
    routeLabel: "精准匹配",
    excerpt:
      "早晚两班复核确认，重发任务未做幂等键校验导致同一时段打印两张票；上线幂等去重后连续十次压测均正常出票。",
    summaryState: "ready",
    l0: "任务重发缺少幂等键校验引发重复出票，补齐去重后压测恢复正常。",
    l1Facts: [
      "根因定位为重发队列缺少幂等键，排除早班原先怀疑的硬件卡纸。",
      "修复后连续十次复验均单次正常出票，无重复记录。",
    ],
  },
  {
    id: "p-generating",
    docTitle: "检索性能压测手记",
    relativePath: "架构记录/检索性能压测手记.md",
    lineRange: "L24–L31",
    routeLabel: "语义补全",
    excerpt:
      "千篇笔记热查阶段将精确编号与自然语言回忆拆路处理：编号直走 FTS 词边界硬匹配，长句回忆走本地向量点积补位。",
    summaryState: "generating",
  },
  {
    id: "p-failed",
    docTitle: "切库隔离与恢复演练",
    relativePath: "架构记录/切库隔离与恢复演练.md",
    lineRange: "L40–L47",
    routeLabel: "语义补全",
    excerpt:
      "切换知识库时丢弃旧库晚到响应并清空旧游标，整包备份恢复前核验归档清单与路径防穿越边界。",
    summaryState: "failed",
    errorText: "对话模型连接超时（15s），未写入缓存，请检查模型服务后重试。",
  },
  {
    id: "p-excluded",
    docTitle: "私人草稿与待整理清单",
    relativePath: "私人草稿/待整理清单.md",
    lineRange: "L3–L8",
    routeLabel: "精准匹配",
    excerpt: "本目录已加入全局排除目录，仅本机只读查看，不参与向量索引与按需 AI 摘要。",
    summaryState: "excluded",
  },
];

export const DEMO_MCP_TREE_ITEMS = [
  { key: "运维笔记", title: "运维笔记", checked: true, excluded: false },
  { key: "架构记录", title: "架构记录", checked: true, excluded: false },
  { key: "读书摘录", title: "读书摘录", checked: false, excluded: false },
  { key: "私人草稿", title: "私人草稿（全局排除，对外隐藏）", checked: false, excluded: true },
] as const;

export const DEMO_PENDING_CONCEPT = {
  name: "幂等键校验",
  sourcePath: "运维笔记/排练厅出票复查记录.md",
  lineNo: 14,
  excerpt: "重发任务未做幂等键校验导致同一时段打印两张票，上线幂等去重后恢复正常。",
  cachedL0: "在任务重试链路中通过唯一请求标识防止重复执行与重复出票的校验机制。",
  regeneratedL0: "利用唯一幂等键拦截重发任务，确保同一业务请求仅生效一次的防重机制。",
} as const;

export const DEMO_SELECTION_CONCEPT = {
  selectedText: "向量点积补位",
  sourcePath: "架构记录/检索性能压测手记.md",
  lineNo: 28,
  excerpt: "编号直走 FTS 词边界硬匹配，长句回忆走本地向量点积补位。",
  cachedL0: "在精确词检索之外，利用本地内存向量相似度对自然语言回忆查询进行语义召回补全。",
  regeneratedL0: "借助本地 Float32Array 向量点积为模糊语义查询补充相关原段的混合检索策略。",
} as const;
