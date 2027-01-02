export type DemoScene =
  | "welcome"
  | "search-home"
  | "capture"
  | "empty-concepts"
  | "empty-graph"
  | "pending-batch"
  | "mcp"
  | "mcp-token-modal"
  | "models";

export interface SampleSearchTerm {
  readonly query: string;
  readonly dirLabel: string;
}

export interface RecentNoteItem {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly updatedAt: string;
}

export interface DemoPassageHit {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly line: number;
  readonly matchLabel: string;
  readonly date: string;
  readonly content: string;
  readonly suggestedName: string;
  readonly suggestedSummary: string;
}

export interface DemoPendingItem {
  readonly key: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly autoSummary: string;
}

export interface DemoMemoryCard {
  readonly id: string;
  readonly path: string;
  readonly lineRange: string;
  readonly excerpt: string;
}

export interface DemoLocalModel {
  readonly provider: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly kind: "embedding" | "chat";
  readonly sizeLabel: string;
  readonly recommended?: boolean;
}

export const DEMO_SAMPLE_TERMS: readonly SampleSearchTerm[] = [
  { query: "Redis 缓存雪崩", dirLabel: "工程复盘" },
  { query: "P18 告警", dirLabel: "工程复盘" },
  { query: "发版回滚步骤", dirLabel: "运维手册" },
];

export const DEMO_RECENT_NOTES: readonly RecentNoteItem[] = [
  {
    id: "doc-1",
    title: "2026-11 Redis 缓存雪崩复盘",
    path: "工程复盘/redis-cache-avalanche.md",
    updatedAt: "今天 09:15",
  },
  {
    id: "doc-2",
    title: "发版与紧急回滚检查清单",
    path: "运维手册/release-rollback-checklist.md",
    updatedAt: "昨天 18:40",
  },
  {
    id: "doc-3",
    title: "P18 网关超时根因记录",
    path: "工程复盘/p18-gateway-timeout.md",
    updatedAt: "3 天前",
  },
];

export const DEMO_PASSAGE_HITS: readonly DemoPassageHit[] = [
  {
    id: "p-1",
    title: "2026-11 Redis 缓存雪崩复盘",
    path: "工程复盘/redis-cache-avalanche.md",
    line: 42,
    matchLabel: "精准匹配",
    date: "2026-11-18",
    content:
      "热点缓存同时过期导致数据库查询量瞬间放大 8 倍。修复方式：为同类缓存增加 10% 至 20% 的随机过期时间，并对同一热点键合并并发回源请求。",
    suggestedName: "缓存随机过期策略",
    suggestedSummary:
      "为同类热点缓存叠加 10% 至 20% 的随机过期时间，避免集中失效引发数据库查询激增。",
  },
  {
    id: "p-2",
    title: "P18 网关超时根因记录",
    path: "工程复盘/p18-gateway-timeout.md",
    line: 19,
    matchLabel: "精准匹配",
    date: "2026-11-04",
    content:
      "P18 告警并非数据库慢查询所致，而是连接池耗尽后健康检查仍返回 200，导致流量持续打入异常节点。",
    suggestedName: "健康检查误报可用",
    suggestedSummary: "连接池耗尽后健康检查仍返回 200，导致网关持续向异常节点分发请求。",
  },
];

export const DEMO_PENDING_ITEMS: readonly DemoPendingItem[] = [
  {
    key: "cache-dedup",
    name: "并发回源合并",
    sourcePath: "工程复盘/redis-cache-avalanche.md",
    line: 44,
    autoSummary: "同一热点缓存失效时只放行首个回源查询，其余并发请求复用该次结果。",
  },
  {
    key: "canary-release",
    name: "灰度发布检查",
    sourcePath: "运维手册/release-rollback-checklist.md",
    line: 27,
    autoSummary: "新版本先切入 5% 内部流量观察错误率与延迟，确认稳定后再全量发布。",
  },
  {
    key: "idempotent-retry",
    name: "写请求幂等校验",
    sourcePath: "工程复盘/p18-gateway-timeout.md",
    line: 36,
    autoSummary: "重试写请求必须携带同一请求编号，服务端复用已处理结果避免重复扣减。",
  },
];

export const DEMO_MCP_MEMORY_CARDS: readonly DemoMemoryCard[] = [
  {
    id: "mem-1",
    path: "工程复盘/redis-cache-avalanche.md",
    lineRange: "第 42–45 行",
    excerpt:
      "热点缓存同时过期导致数据库查询量瞬间放大 8 倍。修复方式：为同类缓存增加 10% 至 20% 的随机过期时间，并对同一热点键合并并发回源请求。",
  },
  {
    id: "mem-2",
    path: "工程复盘/p18-gateway-timeout.md",
    lineRange: "第 19–22 行",
    excerpt:
      "P18 告警并非数据库慢查询所致，而是连接池耗尽后健康检查仍返回 200，导致流量持续打入异常节点。",
  },
];

export const DEMO_LOCAL_MODELS: readonly DemoLocalModel[] = [
  {
    provider: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
    kind: "chat",
    sizeLabel: "4.7 GB",
  },
  {
    provider: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "bge-m3",
    kind: "embedding",
    sizeLabel: "1.2 GB",
    recommended: true,
  },
];

export const DEMO_SETTINGS_ITEMS = [
  { key: "models", label: "模型与索引" },
  { key: "privacy", label: "隐私保护" },
  { key: "mcp", label: "AI 助手（MCP）" },
  { key: "backup", label: "备份与恢复" },
  { key: "logs", label: "运行日志" },
] as const;

export const DEMO_CLAUDE_CLI_WITH_TOKEN =
  'claude mcp add --transport http cheeses http://127.0.0.1:3100/mcp --header "Authorization: Bearer chz_live_9f3a8c2e71b40d6e5a12f8c9b0d3e41a"';
export const DEMO_MCP_JSON_WITH_TOKEN = JSON.stringify(
  {
    mcpServers: {
      cheeses: {
        type: "http",
        url: "http://127.0.0.1:3100/mcp",
        headers: {
          Authorization: "Bearer chz_live_9f3a8c2e71b40d6e5a12f8c9b0d3e41a",
        },
      },
    },
  },
  null,
  2,
);
