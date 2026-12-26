export type DemoFreshness = "fresh" | "changed" | "deleted";

export interface DemoConceptItem {
  readonly id: string;
  readonly name: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly sourcePath: string;
  readonly freshness: DemoFreshness;
  readonly evidenceCount: number;
}

export const DEMO_CONCEPTS: readonly DemoConceptItem[] = [
  {
    id: "c-1",
    name: "串行写队列",
    typeLabel: "机制",
    summary: "所有正式知识落盘经单一串行队列原子执行，防止并发覆盖。",
    sourcePath: "架构/存储与并发约定.md",
    freshness: "changed",
    evidenceCount: 2,
  },
  {
    id: "c-2",
    name: "目录访问白名单",
    typeLabel: "规则",
    summary: "按知识库目录粒度控制 MCP 客户端可读范围，默认关闭。",
    sourcePath: "安全/客户端访问授权.md",
    freshness: "fresh",
    evidenceCount: 3,
  },
  {
    id: "c-3",
    name: "旧版离线同步表",
    typeLabel: "历史",
    summary: "早期单机导入脚本使用的中间映射说明。",
    sourcePath: "归档/离线同步方案.md",
    freshness: "deleted",
    evidenceCount: 1,
  },
  {
    id: "c-4",
    name: "语义向量缓存",
    typeLabel: "存储",
    summary: "独立派生库保存片段向量与按需摘要，原文改动即失效。",
    sourcePath: "检索/混合召回设计.md",
    freshness: "fresh",
    evidenceCount: 2,
  },
];

export const DEMO_DRIFT_DIFF = {
  documentTitle: "存储与并发约定",
  relativePath: "架构/存储与并发约定.md",
  oldLocator: "L42",
  newLocator: "L46",
  oldExcerpt: "写入请求进入内存队列顺序落盘，发生冲突时返回 409 并保留原文件。",
  currentExcerpt:
    "写入请求经单一串行队列顺序落盘，附带文件哈希乐观锁；并发冲突返回 409 且保证失败零副作用。",
  refreshedSummaryDraft:
    "正式知识落盘统一经单一串行队列与文件哈希乐观锁执行，并发冲突返回 409 且失败零副作用。",
};

export interface DemoRecordItem {
  readonly id: string;
  readonly kind: "变更" | "调用";
  readonly time: string;
  readonly actor: string;
  readonly title: string;
  readonly detail: string;
}

export const DEMO_CONCEPT_RECORDS: readonly DemoRecordItem[] = [
  {
    id: "r-1",
    kind: "变更",
    time: "今天 14:20",
    actor: "林安",
    title: "同步来源引用",
    detail: "存储与并发约定.md · L42 → L46",
  },
  {
    id: "r-2",
    kind: "变更",
    time: "昨天 18:05",
    actor: "林安",
    title: "审批通过变更申请",
    detail: "补充并发冲突 409 语义说明",
  },
  {
    id: "r-3",
    kind: "调用",
    time: "昨天 11:30",
    actor: "系统",
    title: "MCP 客户端读取概念",
    detail: "令牌：Claude Code · 命中 1 条 · 12 ms",
  },
];

export interface DemoMcpLogItem {
  readonly id: string;
  readonly time: string;
  readonly tokenName: string;
  readonly toolName: string;
  readonly querySummary: string;
  readonly status: "ok" | "blocked";
  readonly durationMs: number;
}

export const DEMO_MCP_LOGS: readonly DemoMcpLogItem[] = [
  {
    id: "log-1",
    time: "15:42:18",
    tokenName: "Claude Code",
    toolName: "概念详情",
    querySummary: "串行写队列（命中 1，来源已变更）",
    status: "ok",
    durationMs: 14,
  },
  {
    id: "log-2",
    time: "15:39:04",
    tokenName: "Cursor 工作区",
    toolName: "片段检索",
    querySummary: "并发冲突 409（命中 3）",
    status: "ok",
    durationMs: 28,
  },
  {
    id: "log-3",
    time: "15:12:51",
    tokenName: "Cursor 工作区",
    toolName: "片段上下文",
    querySummary: "私有目录未开放访问",
    status: "blocked",
    durationMs: 6,
  },
];

export const DEMO_CLI_COMMANDS = {
  claudeHttp:
    'claude mcp add --transport http cheeses http://127.0.0.1:3721/mcp --header "Authorization: Bearer <API_TOKEN>"',
  stdioCmd: "claude mcp add --transport stdio cheeses -- npx -y cheeses-mcp",
  mcpJson: JSON.stringify(
    {
      mcpServers: {
        cheeses: {
          url: "http://127.0.0.1:3721/mcp",
          headers: {
            Authorization: "Bearer <API_TOKEN>",
          },
        },
      },
    },
    null,
    2,
  ),
};
