import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";

export const DEMO_LIBRARY_DISPLAY_NAME = "示例笔记" as const;
export const DEMO_ENGINEERING_DOMAIN_ID = "d0000002-0000-4000-8000-000000000002" as const;
export const DEMO_SEED_TIMESTAMP = "2026-11-26T09:00:00.000Z" as const;

export const DEMO_OPEN_PASSAGE_DIRS = ["工程复盘", "运维手册", "架构笔记"] as const;

export interface DemoNoteTemplate {
  readonly id: string;
  readonly relativePath: string;
  readonly title: string;
  readonly content: string;
}

export interface DemoConceptTemplate {
  readonly id: string;
  readonly fileName: string;
  readonly name: string;
  readonly domainIds: readonly string[];
  readonly aliases: readonly string[];
  readonly summary: string;
  readonly tags: readonly string[];
  readonly keyPoints: readonly string[];
  readonly freeBody: string;
  readonly evidence: ReadonlyArray<{
    readonly docId: string;
    readonly locator: string;
    readonly excerpt: string;
    /** 显式提供旧哈希以构建 1 处确定性的「原文已变更」示例（绝不改写原 `.md`）。 */
    readonly staleHash?: string;
  }>;
}

export interface DemoRelationTemplate {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly relationType: "BROADER" | "DEPENDS_ON" | "PAIRS_WITH" | "CONTRASTS_WITH" | "RELATED_TO";
  readonly rationale: string;
}

export const DEMO_NOTE_TEMPLATES: readonly DemoNoteTemplate[] = [
  {
    id: "demo-doc-redis-avalanche",
    relativePath: "工程复盘/redis-cache-avalanche.md",
    title: "2026-11 Redis 缓存雪崩复盘",
    content: [
      "---",
      "date: 2026-11-18",
      "tags: [redis, 缓存, 复盘]",
      "---",
      "",
      "# 2026-11 Redis 缓存雪崩复盘",
      "",
      "## 事件经过",
      "大促预热脚本把 1200 个热点商品缓存设成了同一整点过期时间，零点瞬间全部失效。",
      "数据库只读实例在 15 秒内连接数打满，核心商品详情接口超时率飙升至 42%。",
      "",
      "## 修复结论",
      "热点缓存同时过期导致数据库查询量瞬间放大 8 倍。",
      "为同类热点缓存叠加 10% 至 20% 随机过期时间，避免集中失效。",
      "落地 [[缓存随机过期策略]] 后，并对同一热点键启用 [[并发回源合并]]，仅放行首个回源查询。",
      "压测恢复正常，核心接口 P99 回到 38 ms。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-p18-timeout",
    relativePath: "工程复盘/p18-gateway-timeout.md",
    title: "P18 网关超时根因记录",
    content: [
      "---",
      "date: 2026-11-04",
      "tags: [P18, 网关, 告警]",
      "---",
      "",
      "# P18 网关超时根因记录",
      "",
      "## 根因定位",
      "本次 P18 告警初期怀疑数据库慢查询，排查慢日志后排除 SQL 锁等待。",
      "真实根因是连接池耗尽后健康检查仍返回 200，流量持续打入异常节点。",
      "调整 [[健康检查探针]] 改为检测连接池可用连接数，异常节点 5 秒内自动摘除。",
      "同时要求重试链路配合 [[写请求幂等校验]]，避免超时重发导致重复下单。",
      "后续同类告警恢复时间从 18 分钟降至 30 秒内。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-mysql-deadlock",
    relativePath: "工程复盘/mysql-deadlock-order.md",
    title: "订单支付 MySQL 死锁排查",
    content: [
      "---",
      "date: 2026-10-22",
      "tags: [mysql, 死锁, 支付]",
      "---",
      "",
      "# 订单支付 MySQL 死锁排查",
      "",
      "## 现象与日志",
      "并发回调更新订单状态与优惠券核销记录时，InnoDB 出现环形等待并回滚其中一条事务。",
      "",
      "## 处理方案",
      "统一所有写事务按订单编号升序加锁，并缩短事务内外部 HTTP 调用耗时。",
      "支付回调入口补齐 [[写请求幂等校验]]，确保重试不会重复扣减库存或余额。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-rollback-checklist",
    relativePath: "运维手册/release-rollback-checklist.md",
    title: "发版与紧急回滚检查清单",
    content: [
      "---",
      "date: 2026-11-12",
      "tags: [发版, 回滚, 手册]",
      "---",
      "",
      "# 发版与紧急回滚检查清单",
      "",
      "## 发布前检查",
      "1. 执行 [[灰度发布检查]]，先切入 5% 内部流量观察错误率与接口延迟 10 分钟。",
      "2. 确认数据库变更向后兼容旧版本镜像，支持无损回退。",
      "",
      "## 紧急回滚步骤",
      "1. 先暂停新版本发布流水线，防止二次触发自动部署。",
      "2. 按 [[发版回滚预案]] 将网关流量切回上一个稳定镜像，并核对错误率降至 0.1% 以下。",
      "3. 确认写请求已携带幂等编号，再清理队列积压任务。",
      "4. 回滚完成后在复盘文档登记影响时长与触发条件。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-oncall-triage",
    relativePath: "运维手册/oncall-alert-triage.md",
    title: "值班告警分级与响应手册",
    content: [
      "---",
      "date: 2026-10-30",
      "tags: [值班, 告警, P18]",
      "---",
      "",
      "# 值班告警分级与响应手册",
      "",
      "## 响应分级",
      "- P0 核心交易中断：5 分钟内拉齐排查并优先评估执行 [[发版回滚预案]]。",
      "- P18 网关超时或探针异常：先核查 [[健康检查探针]] 与上游连接池饱和度。",
      "",
      "## 恢复确认",
      "错误率稳定 10 分钟后再逐步恢复自动化发布与定时任务，并留存时间线记录。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-local-rag",
    relativePath: "架构笔记/local-first-rag-notes.md",
    title: "本地笔记检索与 MCP 记忆架构笔记",
    content: [
      "---",
      "date: 2026-11-25",
      "tags: [MCP, 检索, 架构]",
      "---",
      "",
      "# 本地笔记检索与 MCP 记忆架构笔记",
      "",
      "## 核心设计原则",
      "本地 Markdown 目录是唯一原文真身，检索与外部 AI 助手只做只读索引与引用。",
      "每一条 AI 回答都必须通过 [[可溯源引用]] 附带原始文件路径与精确行号，方便人工秒核。",
      "",
      "## 两阶使用节奏",
      "平时直接写普通 Markdown 笔记即可全文秒搜，遇到高频复用的结论（如 [[缓存随机过期策略]]）再按需存为概念卡片。",
      "",
    ].join("\n"),
  },
  {
    id: "demo-doc-idempotency",
    relativePath: "架构笔记/api-idempotency-guide.md",
    title: "核心写接口幂等设计指南",
    content: [
      "---",
      "date: 2026-11-08",
      "tags: [幂等, 接口设计]",
      "---",
      "",
      "# 核心写接口幂等设计指南",
      "",
      "## 关键约束",
      "网关超时、队列重试或执行 [[发版回滚预案]] 时，客户端与上游都会重复投递写请求。",
      "通过 [[写请求幂等校验]] 复用同一请求编号的处理结果，把状态机与副作用锁定在单次执行。",
      "",
    ].join("\n"),
  },
];

export const DEMO_CONCEPT_IDS = {
  CACHE_JITTER: "demo-concept-0001-4000-8000-000000000001",
  HEALTH_PROBE: "demo-concept-0002-4000-8000-000000000002",
  ROLLBACK_PLAN: "demo-concept-0003-4000-8000-000000000003",
  TRACEABLE_CITATION: "demo-concept-0004-4000-8000-000000000004",
} as const;

export const DEMO_CONCEPT_TEMPLATES: readonly DemoConceptTemplate[] = [
  {
    id: DEMO_CONCEPT_IDS.CACHE_JITTER,
    fileName: "缓存随机过期策略.md",
    name: "缓存随机过期策略",
    domainIds: [DEFAULT_DOMAIN_ID, DEMO_ENGINEERING_DOMAIN_ID],
    aliases: ["随机 TTL", "Cache Jitter"],
    summary: "为同类热点缓存叠加 10% 至 20% 的随机过期时间，避免集中失效引发数据库查询激增。",
    tags: ["redis", "高可用"],
    keyPoints: [
      "为同一批次预热的热点键叠加 10%–20% 随机过期偏移",
      "搭配单键并发回源合并，避免失效瞬间击穿数据库",
    ],
    freeBody: "在热点商品与高频配置缓存场景中作为默认防雪崩基线策略使用。",
    evidence: [
      {
        docId: "demo-doc-redis-avalanche",
        locator: "L14",
        excerpt: "为同类热点缓存叠加 10% 至 20% 随机过期时间，避免集中失效。",
      },
    ],
  },
  {
    id: DEMO_CONCEPT_IDS.HEALTH_PROBE,
    fileName: "健康检查探针.md",
    name: "健康检查探针",
    domainIds: [DEFAULT_DOMAIN_ID, DEMO_ENGINEERING_DOMAIN_ID],
    aliases: ["Readiness Probe"],
    summary: "服务就绪探针须校验真实依赖（如连接池可用数），防止异常节点误报 200 持续承接流量。",
    tags: ["网关", "可观测"],
    keyPoints: [
      "探针应检查关键连接池与线程池可用余量而非仅返回固定 200",
      "异常节点在 5 秒内自动摘除，缩短 P18 告警恢复时长",
    ],
    freeBody: "P18 网关超时复盘后固化为所有核心微服务上线前必查项。",
    evidence: [
      {
        docId: "demo-doc-p18-timeout",
        locator: "L10",
        excerpt: "真实根因是连接池耗尽后健康检查仍返回 200，流量持续打入异常节点。",
      },
    ],
  },
  {
    id: DEMO_CONCEPT_IDS.ROLLBACK_PLAN,
    fileName: "发版回滚预案.md",
    name: "发版回滚预案",
    domainIds: [DEFAULT_DOMAIN_ID, DEMO_ENGINEERING_DOMAIN_ID],
    aliases: ["紧急回滚"],
    summary: "发布异常时先冻结流水线、切回上一稳定镜像并核验错误率达标，再清理积压任务。",
    tags: ["运维", "发版"],
    keyPoints: [
      "先暂停发布流水线避免自动重部署覆盖回滚状态",
      "切换稳定镜像并核对错误率指标后，再按幂等约束清理队列",
    ],
    freeBody:
      "本条示范「原文已变更」状态：原笔记已将错误率阈值从 0.5% 收紧到 0.1%，可在来源区直接对照更新。",
    evidence: [
      {
        docId: "demo-doc-rollback-checklist",
        locator: "L14",
        excerpt: "按 [[发版回滚预案]] 将网关流量切回上一个稳定镜像，并核对错误率降至 0.5% 以下。",
        staleHash: "sha256:0000000000000000000000000000000000000000000000000000000000000001",
      },
    ],
  },
  {
    id: DEMO_CONCEPT_IDS.TRACEABLE_CITATION,
    fileName: "可溯源引用.md",
    name: "可溯源引用",
    domainIds: [DEFAULT_DOMAIN_ID, DEMO_ENGINEERING_DOMAIN_ID],
    aliases: ["原文溯源"],
    summary: "所有检索结果与 AI 助手回答都携带原始 Markdown 文件路径与行号，确保人可即时核验原文。",
    tags: ["MCP", "架构"],
    keyPoints: [
      "原始 Markdown 文件永久只读，零改动不污染个人笔记",
      "人搜与 MCP 查询共享同一套路径+行号溯源标准",
    ],
    freeBody: "支撑本地知识库既能零整理即用，又能按需沉淀长期概念资产。",
    evidence: [
      {
        docId: "demo-doc-local-rag",
        locator: "L10",
        excerpt:
          "每一条 AI 回答都必须通过 [[可溯源引用]] 附带原始文件路径与精确行号，方便人工秒核。",
      },
    ],
  },
];

export const DEMO_RELATION_TEMPLATES: readonly DemoRelationTemplate[] = [
  {
    id: "demo-rel-0001-4000-8000-000000000001",
    sourceId: DEMO_CONCEPT_IDS.HEALTH_PROBE,
    targetId: DEMO_CONCEPT_IDS.ROLLBACK_PLAN,
    relationType: "PAIRS_WITH",
    rationale: "探针自动摘除异常节点与发版回滚预案共同构成故障快速止血闭环。",
  },
  {
    id: "demo-rel-0002-4000-8000-000000000002",
    sourceId: DEMO_CONCEPT_IDS.CACHE_JITTER,
    targetId: DEMO_CONCEPT_IDS.HEALTH_PROBE,
    relationType: "RELATED_TO",
    rationale: "两者均用于防止局部异常放大为级联雪崩。",
  },
  {
    id: "demo-rel-0003-4000-8000-000000000003",
    sourceId: DEMO_CONCEPT_IDS.ROLLBACK_PLAN,
    targetId: DEMO_CONCEPT_IDS.TRACEABLE_CITATION,
    relationType: "DEPENDS_ON",
    rationale: "回滚阈值与步骤变更依赖原文溯源及时提醒概念更新。",
  },
];
