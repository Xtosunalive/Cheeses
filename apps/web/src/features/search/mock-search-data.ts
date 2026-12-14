export type SearchScopeTab = "all" | "passages" | "concepts";

type PassageMatchMode = "same_passage" | "scattered";

type PassageKindLabel = "实践" | "复盘" | "引语" | "教程";

export type PassageLinkKind = "更正" | "后续" | "同事件";

export interface MockSearchConceptNode {
  id: string;
  name: string;
  domainName: string;
  aliases: string[];
  summary: string;
  keyPoints: string[];
  properties: Record<string, string>;
  evidenceCount: number;
  relationCount: number;
  updatedAt: string;
  hasPii?: boolean;
  children: Array<{
    id: string;
    name: string;
    relationLabel: string;
    summary: string;
  }>;
}

interface MockPassageFollowUp {
  id: string;
  linkKind: PassageLinkKind;
  eventDate: string | null;
  documentId: string;
  documentTitle: string;
  documentPath: string;
  lineStart: number;
  excerpt: string;
}

export interface MockSearchPassageItem {
  id: string;
  documentId: string;
  documentTitle: string;
  documentPath: string;
  lineStart: number;
  lineEnd: number;
  eventDate: string | null;
  matchMode: PassageMatchMode;
  kindLabel: PassageKindLabel;
  isTutorialOrQuote: boolean;
  hasPii?: boolean;
  matchedTerms: string[];
  content: string;
  contextBefore: string[];
  contextAfter: string[];
  followUps: MockPassageFollowUp[];
}

export const MOCK_SEARCH_CONCEPTS: MockSearchConceptNode[] = [
  {
    id: "concept-cache-avalanche",
    name: "缓存雪崩防护",
    domainName: "系统稳定性",
    aliases: ["雪崩熔断", "多级缓存兜底"],
    summary: "通过随机过期时间打散、热点永不过期与本地二级缓存，避免大量键同时失效压垮下游数据库。",
    keyPoints: [
      "基础过期时间叠加 10% 至 20% 随机抖动，打散集中失效窗口",
      "核心配置与热点榜单采用逻辑过期配合后台异步刷新",
      "数据库连接池前增加单飞合并与降级熔断阈值",
    ],
    properties: {
      概念类型: "稳定性模式",
      适用阶段: "高并发读链路",
      关联文档: "4 篇工程复盘",
    },
    evidenceCount: 6,
    relationCount: 5,
    updatedAt: "2026-12-10",
    children: [
      {
        id: "concept-singleflight",
        name: "单飞请求合并",
        relationLabel: "关联概念",
        summary: "同一缓存键在回源窗口内仅放行首个请求，其余并发请求共享回源结果。",
      },
      {
        id: "concept-circuit-breaker",
        name: "下游熔断降级",
        relationLabel: "常见模式",
        summary: "数据库响应超时率超过阈值时直接返回兜底快照，保护核心交易链路。",
      },
    ],
  },
  {
    id: "concept-token-bucket",
    name: "令牌桶限流",
    domainName: "系统稳定性",
    aliases: ["平滑突发限流"],
    summary:
      "以固定速率向桶内注入令牌，允许可控的短时突发流量，同时将长期平均速率限制在安全水位内。",
    keyPoints: [
      "网关层按租户与接口维度维护独立令牌桶配额",
      "突发容量设为平均每秒请求数的 2 倍以内，避免误杀正常波峰",
      "触发限流时返回明确重试建议头，避免客户端盲目重试放大流量",
    ],
    properties: {
      概念类型: "流量治理",
      部署位置: "API 网关与核心服务",
      关联文档: "3 篇设计文档",
    },
    evidenceCount: 4,
    relationCount: 3,
    updatedAt: "2026-12-08",
    children: [
      {
        id: "concept-adaptive-concurrency",
        name: "自适应并发控制",
        relationLabel: "关联概念",
        summary: "根据实时排队延迟动态收紧并发窗口，减少静态阈值调参成本。",
      },
    ],
  },
];

export const MOCK_SEARCH_PASSAGES_PAGE_1: MockSearchPassageItem[] = [
  {
    id: "passage-101",
    documentId: "doc-cache-postmortem",
    documentTitle: "缓存雪崩复盘",
    documentPath: "工程实践/缓存雪崩复盘.md",
    lineStart: 28,
    lineEnd: 34,
    eventDate: "2026-11-18",
    matchMode: "same_passage",
    kindLabel: "实践",
    isTutorialOrQuote: false,
    matchedTerms: ["缓存雪崩", "随机抖动", "单飞合并"],
    content:
      "大促零点前批量预热的商品详情键在次日凌晨同时到期，引发数据库读连接打满。事后我们在所有预热键的过期时间上叠加了 15 分钟随机抖动，并在回源入口接入单飞合并，将峰值穿透查询压降了九成以上。",
    contextBefore: [
      "## 根因定位与流量还原",
      "监控显示 02:00:03 起商品服务 CPU 在十秒内飙升至 96%，慢查询日志全部集中在同一张基础表。",
    ],
    contextAfter: [
      "此外，我们在本地进程内保留了 30 秒只读兜底快照，即便远端缓存集群抖动也能维持基本可用。",
      "后续压测验证表明，相同并发下数据库连接池水位稳定在 35% 以下。",
    ],
    followUps: [
      {
        id: "fu-201",
        linkKind: "后续",
        eventDate: "2026-12-02",
        documentId: "doc-gateway-upgrade",
        documentTitle: "网关限流与降级演练",
        documentPath: "工程实践/网关限流与降级演练.md",
        lineStart: 54,
        excerpt: "十二月初全链路演练中，单飞合并在缓存集群主从切换期间未触发任何慢查询告警。",
      },
      {
        id: "fu-202",
        linkKind: "更正",
        eventDate: null,
        documentId: "doc-cache-checklist",
        documentTitle: "缓存上线检查清单",
        documentPath: "团队规范/缓存上线检查清单.md",
        lineStart: 19,
        excerpt: "更正早先固定 2 小时过期的模板配置，统一改为基准时长加随机偏移函数。",
      },
    ],
  },
  {
    id: "passage-102",
    documentId: "doc-gateway-upgrade",
    documentTitle: "网关限流与降级演练",
    documentPath: "工程实践/网关限流与降级演练.md",
    lineStart: 41,
    lineEnd: 46,
    eventDate: "2026-12-02",
    matchMode: "scattered",
    kindLabel: "复盘",
    isTutorialOrQuote: false,
    hasPii: true,
    matchedTerms: ["缓存雪崩", "熔断阈值"],
    content:
      "在模拟缓存雪崩场景时，单纯依赖静态限流容易误伤高频长尾接口。将熔断阈值与下游数据库连接池等待队列挂钩后，系统可在 3 秒内自动切换只读兜底模式，无需人工介入值守。",
    contextBefore: [
      "## 演练过程记录",
      "本次演练覆盖核心下单与商品查询两个集群，关闭了三分之一的缓存分片。",
    ],
    contextAfter: ["演练结束后值班同学补充了自动恢复观测窗口，避免流量刚回落时过早放开全量回源。"],
    followUps: [],
  },
  {
    id: "passage-103",
    documentId: "doc-distributed-reading",
    documentTitle: "分布式系统读书笔记",
    documentPath: "阅读摘录/分布式系统读书笔记.md",
    lineStart: 76,
    lineEnd: 81,
    eventDate: null,
    matchMode: "same_passage",
    kindLabel: "引语",
    isTutorialOrQuote: true,
    matchedTerms: ["缓存雪崩", "降级"],
    content:
      "> 缓存失效本身不是事故，真正致命的是成千上万个并发请求同时意识到缓存失效，并决定在同一毫秒内亲自去数据库重新计算同一份结果。",
    contextBefore: [
      "### 第七章 过载与级联故障",
      "作者在讨论高并发读系统时特别强调了请求放大效应。",
    ],
    contextAfter: ["结合我们团队去年的故障复盘，这一段几乎精准描述了当时的连接池耗尽过程。"],
    followUps: [],
  },
];

export const MOCK_SEARCH_PASSAGES_PAGE_2: MockSearchPassageItem[] = [
  {
    id: "passage-104",
    documentId: "doc-redis-tutorial",
    documentTitle: "缓存高可用实践入门",
    documentPath: "教程汇总/缓存高可用实践入门.md",
    lineStart: 12,
    lineEnd: 18,
    eventDate: "2026-09-14",
    matchMode: "same_passage",
    kindLabel: "教程",
    isTutorialOrQuote: true,
    matchedTerms: ["缓存雪崩", "随机抖动"],
    content:
      "教程步骤：在初始化缓存写入工具类时，将默认过期时间从固定常量替换为基准值加上随机抖动区间，并为热点查询接口注册空值占位与回源互斥锁。",
    contextBefore: [
      "## 第一节 防止集中失效",
      "本节演示如何在常见业务服务中用最少代码完成缓存防雪崩改造。",
    ],
    contextAfter: ["完成上述配置后，建议配合压测脚本模拟整批键过期，观察数据库 QPS 曲线是否平滑。"],
    followUps: [],
  },
];
