export type V312SettingsTab = "models" | "privacy" | "mcp" | "org" | "backup" | "logs";

export type V312PreviewScene =
  | "settings-mcp"
  | "settings-models"
  | "settings-privacy"
  | "doc-return";

export type V312PassageDetailLevel = "summary" | "key_points" | "full_text";

export type V312TestMode = "passage" | "concept";

export interface V312DemoPassageHit {
  readonly passageId: string;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly folderName: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly summary: string;
  readonly keyPoints: readonly string[];
  readonly fullText: string;
  readonly truncated: boolean;
}

export interface V312DemoConceptResult {
  readonly status: "hit" | "partial" | "miss";
  readonly matchedConcepts: readonly {
    readonly id: string;
    readonly name: string;
    readonly domain: string;
  }[];
  readonly missingTerms: readonly string[];
  readonly suggestion?: string;
}

export interface V312DemoToken {
  readonly id: string;
  readonly name: string;
  readonly masked: string;
  readonly domains: readonly string[];
  readonly expiresLabel: string;
}

export interface V312DemoMcpLog {
  readonly id: string;
  readonly tokenName: string;
  readonly toolName: string;
  readonly querySummary: string;
  readonly status: "ok" | "blocked";
  readonly durationMs: number;
  readonly time: string;
}

export interface V312ReturnContext {
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly mode: V312TestMode;
  readonly detailLevel: V312PassageDetailLevel;
  readonly targetPassageId: string;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly scrollTop: number;
}

export const V312_SETTINGS_NAV: ReadonlyArray<{
  readonly key: V312SettingsTab;
  readonly label: string;
}> = [
  { key: "models", label: "模型与索引" },
  { key: "privacy", label: "隐私保护" },
  { key: "mcp", label: "MCP" },
  { key: "org", label: "账号与组织" },
  { key: "backup", label: "备份与恢复" },
  { key: "logs", label: "运行日志" },
];

export const V312_DEMO_DOMAINS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly conceptCount: number;
  readonly defaultEnabled: boolean;
}> = [
  { id: "domain-retrieval", name: "检索架构", conceptCount: 24, defaultEnabled: true },
  { id: "domain-governance", name: "数据治理", conceptCount: 16, defaultEnabled: true },
  { id: "domain-frontend", name: "前端交互", conceptCount: 19, defaultEnabled: false },
];

export const V312_DEMO_DIRS: ReadonlyArray<{
  readonly path: string;
  readonly label: string;
  readonly excluded: boolean;
  readonly defaultEnabled: boolean;
}> = [
  { path: "notes/architecture", label: "系统架构笔记", excluded: false, defaultEnabled: true },
  { path: "notes/engineering", label: "工程实践记录", excluded: false, defaultEnabled: true },
  { path: "notes/frontend", label: "界面规范与组件", excluded: false, defaultEnabled: false },
  { path: "notes/finance", label: "财务与薪酬", excluded: true, defaultEnabled: false },
];

export const V312_DEMO_TOKENS: ReadonlyArray<V312DemoToken> = [
  {
    id: "tok-claude-desktop",
    name: "桌面端开发助手",
    masked: "chs_****_9a2f",
    domains: ["检索架构", "数据治理"],
    expiresLabel: "长期有效",
  },
  {
    id: "tok-cursor-review",
    name: "代码评审助手",
    masked: "chs_****_4c18",
    domains: ["检索架构"],
    expiresLabel: "30 天后过期",
  },
];

export const V312_DEMO_QUICK_CONNECT: {
  readonly claudeCode: string;
  readonly genericJson: string;
  readonly stdioCommand: string;
} = {
  claudeCode:
    "claude mcp add cheeses --transport stdio --env CHEESES_MCP_TOKEN=<YOUR_MCP_TOKEN> -- npx @cheeses/mcp-server --library <YOUR_LIBRARY_DIR>",
  genericJson:
    '{"mcpServers":{"cheeses":{"command":"npx","args":["@cheeses/mcp-server","--library","<YOUR_LIBRARY_DIR>"],"env":{"CHEESES_MCP_TOKEN":"<YOUR_MCP_TOKEN>"}}}}',
  stdioCommand:
    "CHEESES_MCP_TOKEN=<YOUR_MCP_TOKEN> npx @cheeses/mcp-server --library <YOUR_LIBRARY_DIR>",
};

export const V312_DEMO_PASSAGES: ReadonlyArray<V312DemoPassageHit> = [
  {
    passageId: "pas-hybrid-01",
    documentId: "doc-hybrid-retrieval",
    documentTitle: "混合检索与重排管线设计",
    folderName: "系统架构笔记",
    startLine: 12,
    endLine: 16,
    summary: "采用倒排关键词与向量召回双路并行，再通过倒数排序融合合并候选片段。",
    keyPoints: [
      "关键词索引负责精确术语与符号匹配",
      "向量召回覆盖同义表述与语义相近段落",
      "融合阶段按片段位置去重并限制单文档占比",
    ],
    fullText:
      "双路召回分别输出前 40 条候选片段后，使用倒数排序融合计算综合得分。\n在合并前先按文档编号与起止行号归并重叠区间，避免同一段落重复占用上下文窗口。\n若向量服务暂不可用，系统自动降级为纯关键词检索并在状态栏提示。",
    truncated: false,
  },
  {
    passageId: "pas-sqlite-02",
    documentId: "doc-sqlite-wal",
    documentTitle: "本地 SQLite WAL 并发读写策略",
    folderName: "工程实践记录",
    startLine: 28,
    endLine: 28,
    summary: "开启 WAL 模式后，读请求不阻塞后台索引写入，仅在检查点合并时短暂加锁。",
    keyPoints: [
      "连接初始化时显式开启 WAL 与正常同步级别",
      "长查询限制单次返回行数以减少锁持有时间",
    ],
    fullText:
      "本地数据库在初始化阶段统一执行 journal_mode=WAL 与 busy_timeout=5000，确保前台检索与后台索引更新可并发运行。",
    truncated: false,
  },
  {
    passageId: "pas-antd-03",
    documentId: "doc-antd-theme",
    documentTitle: "浅深双主题令牌映射约定",
    folderName: "界面规范与组件",
    startLine: 42,
    endLine: 49,
    summary: "所有业务卡片通过组件库主题令牌取色，局部深色容器使用独立作用域避免污染外层。",
    keyPoints: [
      "禁止在组件源码中硬编码十六进制或 RGB 色值",
      "局部高对比卡片通过嵌套配置提供器隔离变量作用域",
      "状态标识统一采用功能色圆点搭配中性文字",
    ],
    fullText:
      "组件开发时应通过 useToken 读取 colorBgContainer、colorBgElevated 与 colorBorderSecondary。\n当页面需要局部深色强调区域时，应使用带独立 cssVar 键名的 ConfigProvider 包裹内部组件。\n文本字号统一由 Typography 组件或基础样式类控制，不再散写内联字号……",
    truncated: true,
  },
];

export const V312_DEMO_CONCEPT_RESULT: V312DemoConceptResult = {
  status: "partial",
  matchedConcepts: [
    { id: "con-rrf", name: "倒数排序融合", domain: "检索架构" },
    { id: "con-wal", name: "WAL 日志模式", domain: "数据治理" },
  ],
  missingTerms: ["分布式事务分片"],
  suggestion: "建议在「数据治理」知识域补充分布式分片与本地事务边界的对比说明。",
};

export const V312_DEMO_MCP_LOGS: ReadonlyArray<V312DemoMcpLog> = [
  {
    id: "log-104",
    tokenName: "桌面端开发助手",
    toolName: "search_passages",
    querySummary: "混合检索 重排",
    status: "ok",
    durationMs: 38,
    time: "14:32:10",
  },
  {
    id: "log-103",
    tokenName: "代码评审助手",
    toolName: "read_document_lines",
    querySummary: "notes/finance/payroll.md",
    status: "blocked",
    durationMs: 6,
    time: "14:29:45",
  },
  {
    id: "log-102",
    tokenName: "桌面端开发助手",
    toolName: "check_concepts",
    querySummary: "倒数排序融合 与 WAL 并发",
    status: "ok",
    durationMs: 52,
    time: "14:25:18",
  },
  {
    id: "log-101",
    tokenName: "代码评审助手",
    toolName: "list_domains",
    querySummary: "全部已授权知识域",
    status: "ok",
    durationMs: 14,
    time: "14:18:03",
  },
];

export const V312_DEMO_TOOLS: ReadonlyArray<{
  readonly name: string;
  readonly label: string;
}> = [
  { name: "list_domains", label: "列出已授权知识域" },
  { name: "get_domain_summary", label: "获取知识域摘要" },
  { name: "search_concepts", label: "检索概念定义" },
  { name: "get_concept_relations", label: "查询概念关联" },
  { name: "check_concepts", label: "检测问题概念覆盖" },
  { name: "search_passages", label: "检索文档片段" },
  { name: "read_document_lines", label: "按行读取文档" },
  { name: "list_authorized_dirs", label: "列出已开放目录" },
  { name: "get_document_outline", label: "获取文档大纲" },
];

export const V312_DEMO_DOC_LINES: Record<
  string,
  ReadonlyArray<{ readonly line: number; readonly text: string }>
> = {
  "doc-hybrid-retrieval": [
    { line: 5, text: "# 混合检索与重排管线设计" },
    { line: 6, text: "" },
    { line: 7, text: "## 1. 设计目标" },
    { line: 8, text: "在本地知识库规模增长到万篇以上时，兼顾精确词法命中与语义扩展能力。" },
    { line: 9, text: "" },
    { line: 10, text: "## 2. 双路召回与融合" },
    { line: 11, text: "检索请求进入后同时分发至倒排索引与向量索引。" },
    { line: 12, text: "双路召回分别输出前 40 条候选片段后，使用倒数排序融合计算综合得分。" },
    {
      line: 13,
      text: "在合并前先按文档编号与起止行号归并重叠区间，避免同一段落重复占用上下文窗口。",
    },
    { line: 14, text: "单篇文档在最终结果中最多保留 3 条高分片段，保证来源多样性。" },
    { line: 15, text: "若向量服务暂不可用，系统自动降级为纯关键词检索并在状态栏提示。" },
    { line: 16, text: "降级期间仍保留行号定位与目录权限校验，不放宽任何隐私边界。" },
    { line: 17, text: "" },
    { line: 18, text: "## 3. 性能基线" },
    { line: 19, text: "冷启动首查耗时控制在 120ms 以内，热缓存检索稳定在 40ms 左右。" },
  ],
  "doc-sqlite-wal": [
    { line: 20, text: "# 本地 SQLite WAL 并发读写策略" },
    { line: 21, text: "" },
    { line: 22, text: "## 1. 并发背景" },
    { line: 23, text: "桌面端经常出现用户前台检索与后台文件监听同步写入同时发生的场景。" },
    { line: 24, text: "传统回滚日志模式在写入期间会阻塞读连接，导致界面出现短暂卡顿。" },
    { line: 25, text: "" },
    { line: 26, text: "## 2. 连接初始化参数" },
    { line: 27, text: "所有读写连接均通过统一工厂函数创建，禁止业务模块自行打开裸连接。" },
    {
      line: 28,
      text: "本地数据库在初始化阶段统一执行 journal_mode=WAL 与 busy_timeout=5000，确保前台检索与后台索引更新可并发运行。",
    },
    { line: 29, text: "同步模式设置为 NORMAL，在断电安全与写入吞吐之间取得平衡。" },
    { line: 30, text: "" },
    { line: 31, text: "## 3. 检查点与长查询控制" },
    { line: 32, text: "后台索引任务每提交 200 条记录后触发一次被动检查点合并。" },
    { line: 33, text: "所有列表查询必须显式附带 LIMIT，避免长事务长期持有旧快照。" },
    { line: 34, text: "应用退出前统一执行 TRUNCATE 检查点，确保单文件备份一致性。" },
  ],
  "doc-antd-theme": [
    { line: 38, text: "# 浅深双主题令牌映射约定" },
    { line: 39, text: "" },
    { line: 40, text: "## 1. 主题单源原则" },
    { line: 41, text: "全站色彩、圆角与边框均由全局主题配置统一派生。" },
    {
      line: 42,
      text: "组件开发时应通过 useToken 读取 colorBgContainer、colorBgElevated 与 colorBorderSecondary。",
    },
    { line: 43, text: "禁止在组件源码中硬编码十六进制或 RGB 色值。" },
    {
      line: 44,
      text: "当页面需要局部深色强调区域时，应使用带独立 cssVar 键名的 ConfigProvider 包裹内部组件。",
    },
    { line: 45, text: "这样可以保证局部深色面板在浅色与深色全站主题下均具备稳定的高对比度。" },
    { line: 46, text: "状态标识统一采用功能色圆点搭配中性文字，避免使用彩色背景标签。" },
    { line: 47, text: "图标尺寸与描边由全局样式单源控制，业务组件内不重复传入尺寸参数。" },
    { line: 48, text: "文本字号统一由 Typography 组件或基础样式类控制，不再散写内联字号。" },
    { line: 49, text: "列表中的数字指标统一开启等宽数字对齐，提升纵向扫读效率。" },
    { line: 50, text: "" },
    { line: 51, text: "## 2. 验收检查" },
    { line: 52, text: "合入主分支前须通过静态样式检查与双主题截图对比。" },
  ],
};
