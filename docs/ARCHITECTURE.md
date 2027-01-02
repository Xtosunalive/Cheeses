# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.16 新手 3 分钟上手与 MCP 30 秒首连`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话**无需读取外部控台仓 `D`，即可完整掌握 `v3.16`（承接 `v3.14` 读时锚定与 `v3.15` `search_memory` 十工具只读证据记忆，并由 `ADR-136` 落地一键启动、回环免登录、无库 Welcome 模式、隔离只读示例库、单人清爽外壳、做活搜索首屏、原段沉淀概念、无模型待确认兜底、0 知识域纯目录原段 MCP 令牌、MCP 3 步首连与本机模型回环探测；零新表、零新增依赖、原 `.md` 永久只读）的产品定位、前后端拓扑、三 SQLite 物理分区、模块边界与自动化守卫红线。
> **单源纪律**：本文件**在轨道 A 架构换版时同步更新**；需求剧本、存储不变量、交互与 MCP 契约、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/v3.16.md`](./releases/v3.16.md) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **唯一主定位**：**本地 Markdown 笔记的可溯源记忆层——人可秒搜原句行号，AI 助手（MCP）精准取证，原文件零改动**。确立两阶预期：① 一阶零整理、零双链、零模型即用（全文检索 + 原段回源 + 30 秒 MCP 目录原段接入）；② 二阶按需把高频术语或结论一键沉淀为带原文锚点的概念与关系图谱。
- **启动与认证收敛（`v3.16 / ADR-136`）**：
  - **一键启动**：`scripts/start.sh`（macOS/Linux）与 `scripts/start-windows.ps1`（Windows）统一检 Node ≥ 22、装依赖、按需构建、单端口启动并在非 `CHEESES_NO_OPEN=1` 时自动打开浏览器。
  - **回环默认免登录**：仅当监听回环地址、未显式设 `CHEESES_AUTH_MODE` 且 `CHEESES_TRUST_PROXY !== "true"` 时默认 `disabled_local_only`；非回环、`CHEESES_TRUST_PROXY=true`、显式 `required` 与 `mcp-stdio` 入口继续严格 fail-closed，回环 Host/Origin 与禁代理头硬拦截零放松。
  - **无库冷启动 Welcome 模式**：显式传入无效 `CHEESES_LIBRARY_DIR` 仍 fail-closed 退出；仅未传目录 + 无激活库 + 回环非代理进 Welcome 态，固定中间件顺序为「安全头 → `RequestContext` → 回环与禁代理头门禁 → `WelcomeMiddleware`」，仅放行静态资源、`/api/auth/status`、`/api/system/status`（扩可选 `welcome_mode` / `is_demo`）、`/api/libraries`、`/api/libraries/demo` 与 `/api/libraries/:id/switch`，其余 `/api/*` 与 `/mcp` 统一拦 `503 LIBRARY_NOT_SELECTED`。
  - **内置只读示例库**：内置 6–8 篇精炼 `.md` 只读模板（含示范概念/关系、1 处原文变更示例与预置开放示例目录的 MCP 样板），挂载时物化至独立缓存沙盒（`is_demo: true`），绝不触碰用户真实目录；用户自有库恒默认 fail-closed 0 目录开放。
- **多端分工（单人清爽外壳与多人协同按认证态切换）**：
  - **欢迎页（无激活库）**：Cheeses Mono 非对称双栏一屏，左栏 3 秒选择自有目录或一键体验示例笔记，右栏提供可交互行号校样与 MCP 引用条；示例库运行态顶栏常驻「当前正在浏览示例笔记 / 切换为我的目录」轻提示。
  - **`搜索`（默认落地页，Logo 与切库统一回 `#/search`）**：空输入态展示索引状态条、2–3 个自动示例搜索词（`GET /api/search/home-hints`，过作者隔离/黑名单/PII 脱敏与顶级目录轮询采样）、最近阅读（切库清空）及仅 Owner 可见的 MCP/模型引导卡；结果卡与右栏预览支持一键「存为概念」（复用 `CreateConceptDialog`，服务端权威写入 `content_hash` 并硬拦排除目录 `403`，支持首句兜底与已配模型按需 L0 自动升级）。
  - **`数据源`**：合并侧栏单一挂载点承接文档目录树；只读富渲染、真实行号下钻、正反向自然引用、收件箱全部同步保持不变。
  - **`概念库`（Glossary + 无双链破零 + 无模型兜底）**：有文档无 `[[双链]]` 时给出明确说明与「去搜索 / 查看示例笔记」入口；无 AI 模型时待确认候选取首条可见非排除摘录首句截断兜底（`packages/shared/src/text-fallback.ts`），解锁 `ready_to_confirm` 与一键/批量确认；单人模式隐藏团队提示，按钮统一「确认保存」。
  - **`图谱`**：全库只读 SVG 图谱总览（永 0 未确认边）+ 无双链友好空态。
  - **`协作待办`**：单人免登录模式在侧栏隐藏并重定向 `#/search`；`required` 多人模式保留审批队列与差异抽屉。
  - **`设置`（单人 5 项 / 多人 6 项）**：单人模式隐藏「账号与组织」（`#/settings/org` 重定向 `#/settings/models`）；保留 `模型与索引`（顶部「本地已安装模型」回环探测卡 + 对话/向量 2 槽位一键填入）、`隐私保护`、`AI 助手（MCP）`（双页签：默认「快速接入」3 步首连 + 0 知识域纯目录令牌 + 一次性带令牌命令弹窗 + 默认「全部」档 `POST /api/mcp/preview-memory` 预览；「高级与运行」收纳概念域授权、安全边界、占位符模板、近 50 条调用记录与 10 只读工具清单）、`备份与恢复`、`运行日志`。
  - **外部 AI 客户端（MCP）**：`stdio` / `Streamable HTTP /mcp`，`Rule 8a` 锁定 **10 只读工具**（含 `v3.15` `search_memory`）；`v3.16` 支持 `scoped_domain_ids: []` 纯目录原段命名令牌（概念门严格 fail-closed 返 0 概念，仅放行 `passage_exposure` 已开放目录，排除目录恒隐藏）。
- **明确不做**：Python、AGPL-3.0 代码、内置或静默下载 Embedding 模型、rerank 第 3 槽位、后台重型 LLM 队列、新增 SQLite DDL 迁移、MCP 写回、自动改写原始 `.md`。

---

## 二、前端壳层拓扑与三 SQLite 核心数据流（`02 / 03 / 06`）

### 1. 前端壳层与工作区拓扑（`v3.16` 定版）

```mermaid
flowchart LR
  BOOT["WelcomePage.tsx（无库冷启动）\n选自有目录 / 一键体验只读示例库"] -->|"useLibraryActivation()"| WORK["AppWorkspace.tsx\nHash Router / 切库清空缓存与最近阅读 / 未保存守卫"]
  THEME["antd-theme.ts + theme.css\nCheeses Mono 浅/深双主题 Token"] --> WORK
  WORK --> TOP["AppTopBar.tsx\n侧栏折叠 / 切库 / 示例库轻提示 / 面包屑 / 全局搜索 / 主题切换"]
  WORK --> SIDENAV["AppSideNav.tsx\n单人 4+1 / 多人 5+1 合并侧栏"]
  SIDENAV --> HOST["MergedSubNavContext.tsx\n单一二级导航挂载宿主"]
  HOST -.->|"数据源"| DOC_TREE["DocumentTreeSidebar.tsx"]
  HOST -.->|"概念库"| DOM_TREE["GlossaryDomainSidebar.tsx"]
  HOST -.->|"设置"| SET_MENU["SettingsLayout.tsx（单人 5 项 / 多人 6 项）"]
  WORK --> ROUTE["WorkspaceRouteContent.tsx"]
  ROUTE --> WS_SEARCH["SearchWorkbenchView.tsx\nSearchHomeEmptyState + 原段存为概念"]
  ROUTE --> WS_DOCS["DocumentsView.tsx\n只读富渲染 + HoverCard + 正反向引用"]
  ROUTE --> WS_GLOSSARY["GlossaryWorkspace.tsx\nCreateConceptDialog + 无双链空态 + 无模型首句兜底"]
  ROUTE --> WS_GRAPH["GraphView.tsx → GraphCanvas.tsx"]
  ROUTE --> WS_SET_MCP["McpPanel.tsx（双页签）\n快速接入 3 步 + 一次性带令牌弹窗 + 全部预览 / 高级与运行"]
  ROUTE --> WS_SET_MOD["ModelsPanel.tsx\nLocalModelProbeCard + ModelSlotCard(prefillDraft)"]
```

### 2. 三 SQLite 物理分区与核心数据流

```mermaid
flowchart LR
  MD["原始 Markdown（永久只读）"] --> SCAN["单 Watcher + 扫描回调链\n1.引用刷新 → 2.向量增量（Embedding 已配即运行）"]
  SCAN --> IDX[".cheeses/index.sqlite\n文档/原段/FTS5/双链/ai_audit_logs"]
  SCAN --> VEC[".cheeses/vectors.sqlite\nFloat32Array 向量 + L0/L1 按需哈希缓存"]
  COL[".cheeses/collab.sqlite (2.3.0 零新 DDL)\n协作权威 + mcp_tokens（JSON 列存 []）"]
  IDX & VEC --> PASS["domains/passages\n精确 FTS 硬短路 / 自然回忆向量补位"]
  IDX & VEC --> SUM["domains/summary（1A 按需即时生成 + 哈希缓存）\nignore_paths 黑名单 + PiiGuard + 单飞去重"]
  IDX --> SEARCH["domains/search\n全局检索 + home-hints 轮询采样脱敏"]
  PROBE["domains/ai/local-probe.ts\n硬编码回环只读 GET Ollama/LM Studio"] --> WEB["Web 单端口托管工作台"]
  PASS & SUM & SEARCH --> WEB
  PASS & COL & IDX --> MCP["domains/mcp（10 只读工具 + search_memory）\n0 域纯目录令牌 / preview-memory / 排除隐藏"]
```

- **物理存储分区（`.cheeses/` 强制 `.gitignore`，切库全隔离，零新增表）**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`，入 Git）**：`ontology.yaml` 保留 `ignore_paths`（全站 AI 唯一目录黑名单）、`access_policy.passage_exposure`（MCP 目录授权）、`concept_types[] / alias_glossary[]`。
  2. **协作权威库（`.cheeses/collab.sqlite`，永不自动删，schema `2.3.0`）**：承载组织账号、提案、修订历史、审计链、`mcp_tokens`（既有 `scoped_domain_ids_json` 列承载 `[]` 零域纯目录令牌）。
  3. **检索派生索引库（`.cheeses/index.sqlite`，随时可重建）**：承载文档、原段、FTS5、双链发现与 `ai_audit_logs`；重建不碰 `collab.sqlite` 与 `vectors.sqlite`。
  4. **独立向量与按需缓存库（`.cheeses/vectors.sqlite`，`ADR-124 / ADR-132`）**：不进 `collab.sqlite`、不进 Git 与常规备份，切库隔离；存原段向量（`Float32Array` BLOB + Node 内存点积）与 1A 按需 L0/L1 哈希缓存。
  5. **本机私有安全层**：`.cheeses/local-security.json`（`0600`），存会话密钥、2 个模型槽位（对话模型 + Embedding 语义检索模型）与 PII 脱敏配置；绝不入备份、零出域。

---

## 三、物理目录与自动化守卫红线（`04`）

```text
cheeses/
├── scripts/                             # start.sh / start-windows.ps1 一键启动 + workflow / check-reuse / pr 门禁
├── packages/shared/src/                 # Zod v4 共享契约（含 text-fallback / search / mcp-memory / ai 探测 Schema）
├── apps/server/src/
│   ├── boot/                            # config / welcome-middleware / runtime-lifecycle / swappable-services / library-runtime
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth-stack / policy / demo-library* / collab-sqlite* / vectors-sqlite* / command* / audit-chain
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── passages/                    # 【Rule 3 禁写】混合原段检索、共同线索与问题文件
│   │   ├── summary/                     # 【Rule 3 禁写】1A 按需即时生成 + 哈希缓存
│   │   ├── ai/                          # 【Rule 3 禁写】model-config / llm-client / PiiGuard / local-probe（硬编码回环只读探测）/ Embedding 增量
│   │   ├── mcp/                         # 【Rule 3 禁写】10 只读工具 / read-gate / passage-gate / memory-gate / token-registry
│   │   ├── documents/                   # 扫描回调链、自然引用、文档详情
│   │   ├── ontology/                    # 概念/域/关系 / evidence-freshness-pure / evidence-freshness-service / pending-l0-prefill-pure
│   │   └── {org,governance,backup,discovery,search,system}/
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9 与 API_PATHS 声明即必挂）
└── apps/web/src/                        # 【Rule 5/6/7】Cheeses Mono 前端壳层与工作区
    ├── AppWorkspace.tsx                 # 主工作区外壳（路由、切库隔离、未保存守卫、Welcome 切换）
    ├── lib/                             # antd-theme / api-client* / auth-context / use-library-activation / use-summary-at-line
    ├── components/shell/                # WelcomePage / DemoLibraryBanner / AppSideNav / AppTopBar / MergedSubNavContext / WorkspaceRouteContent
    └── features/
        ├── search/                      # SearchWorkbenchView / SearchHomeEmptyState / SearchPassageCard
        ├── sources/                     # DocumentsView / DocumentDetailView / DocumentTreeSidebar / ConceptHoverCard
        ├── glossary/                    # GlossaryWorkspace / CreateConceptDialog / ConceptEmptyState / PendingConceptDetail
        ├── graph/                       # GraphView / GraphCanvas / GraphViewStates
        ├── governance/                  # ProposalsInboxView（多人模式协作待办）
        └── settings/                    # SettingsLayout / McpPanel（双页签 3 步首连）/ ModelsPanel / LocalModelProbeCard / ModelSlotCard
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件与函数上限**：新/改业务源码 ≤ 380 行（硬限 400）、薄路由 ≤ 200 行、函数/组件 ≤ 200 行。
- **`Rule 1–3`**：`core/` 禁反向导 `domains/*`；真身与备份磁盘原语走 `core/command` / `core/backup-fs`；`domains/{discovery,ai,mcp,org,passages,summary}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`domains/mcp → domains/passages` 单向只读，`ontology` 禁直导 `summary`）。
- **`Rule 6–9`**：AntD 主题与 `docs/UI-CHECKLIST.md` 守卫（`ui-hygiene`）；`Rule 8a` 锁死 MCP **10 只读工具**白名单且 0 写工具；`Rule 9` 全路由未认证 401 巡检、Owner 双保险与 `API_PATHS` 声明即必挂；`docs-hygiene` 守文档体积与路径。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（零新增依赖、零新表、零 DDL 迁移）**：`Node.js 22`（`>=22.0.0`，原生 `fetch` + `redirect: "error"` + `classifyEgress`）/ `Hono` / `zod v4` / `better-sqlite3`（FTS5 + `.cheeses/vectors.sqlite` `Float32Array` BLOB 内存点积）/ `drizzle-orm` / `chokidar` / `yaml` / `write-file-atomic` / `unified` + `remark-parse` + `remark-gfm`（前端只读富渲染，禁 `rehype-raw`）/ `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`check:reuse` + `Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + `mcp-adversarial` + Welcome/0 域令牌/回环探测/切库隔离/按需竞态负例）+ `Playwright` 端到端与隔离双跑 + Linux/Windows 跨平台 CI + 浅深双主题与 1024px 人工终验。
