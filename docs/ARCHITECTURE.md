# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.13 Cheeses Mono 整站收官`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话**无需读取外部控台仓 `D`，即可完整掌握 `v3.13`（承接 `v3.12` 设置六页 / MCP 七卡试点、快速接入只读配置弹窗与检索测试按行往返，并在 `v3.13` 一次性完成全站 Cheeses Mono 黑白高对比浅/深双主题、合并侧栏外壳、阅读页去卡化与右栏「本文概念」收敛、以及数据源/搜索/概念库/图谱/协作待办五大工作区收官；零新表、零后端接口改动、零新增依赖）的产品定位、前后端拓扑、三 SQLite 物理分区、模块边界与自动化守卫红线。
> **单源纪律**：本文件**在轨道 A 架构换版时同步更新**；需求剧本、存储不变量、交互与 MCP 契约、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/v3.13.md`](./releases/v3.13.md) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：原始 Markdown 永久只读，正式概念与关系经人确认落盘，MCP 严格只读。`v3.10`（`ADR-132`）收敛后台队列与权限心智；`v3.11`（`ADR-133`）补齐确定性概念出处防腐化保鲜与 MCP 调用只读观测；`v3.12` 完成设置六页与 MCP 七卡试点（局部深色检索测试 + 按行往返）；`v3.13` 完成 Cheeses Mono 全站黑白中性色阶（保留浅/深双主题）、合并侧栏外壳、阅读页/浮卡/右栏与五大工作区视觉收敛。
- **多端分工（合并侧栏顶层入口：`搜索 → 数据源 → 概念库 → 图谱 → 协作待办` + 底部 `设置`，0 新增后端路由）**：
  - **`搜索`（第一主入口兼默认落地页）**：`<Segmented>` 切换 `全部 | 文档 | 原段 | 概念`；精确编号/版本（`exactTokens.length > 0`）硬短路走 FTS（100% 零噪零幻觉），自然回忆接 `.cheeses/vectors.sqlite` 向量混合补位（原段卡仅区分「精准匹配 / 语义补全」，不暴露裸分值）；原段卡提供按需折叠「AI 摘要」（命中缓存秒出，未命中现场生成眼前一段 L0/L1 并缓存）与 100% L2 原文行号回源。
  - **`数据源`**：合并侧栏单一挂载点承接文档目录树；作者隔离（`member_source_dirs[]`，直访他人 `404`）、文档属性折叠与真实行号、正反向自然引用、按文件汇总的「问题文件」视图与只读富渲染；阅读区去卡化，概念浮卡精简动作并同步透出异常鲜度点；右栏「本文概念」仅展示有效已确认（无灯）与待补全（琥珀灯）并展开真实行定位；划词新建概念抽屉保留 1A 按需 L0 预填。
  - **`概念库`（手工版 Glossary + 防腐化保鲜）**：合并侧栏单一挂载点承接知识域树；列表顶栏提供「仅看需更新」轻量筛选开关，正常概念零噪声、仅异常概念亮琥珀/红点；概念详情 Tab 收敛为 6 项（「记录」Tab 合并活动与观测）；既有「关联资料/证据」区内嵌新旧原文 Diff 对比与「更新定位 / 重新生成简介（人审落盘）」。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（永 0 未确认边）。
  - **`协作待办`**：他人申请 / 我的申请审批队列与差异抽屉。
  - **`设置`（6 项）**：合并侧栏单一挂载点承接 6 项设置菜单：`模型与索引`（2 槽位 + Embedding 静默增量索引）→ `隐私保护`（PII 脱敏）→ **`MCP`**（开放范围 + 目录授权树 + 多命名令牌 + **快速接入只读配置弹窗** + **局部深色统一试查与按行往返** + **最近 50 条调用只读观测** + 9 只读工具折叠清单）→ `账号与组织` → `备份与恢复` → `运行日志`。
  - **外部 AI 客户端（MCP）**：`stdio` / `Streamable HTTP /mcp`，`Rule 8a` 锁定 **9 只读工具**，叠加按库目录授权 `passage_exposure`（默认关）与主动排除彻底隐藏；在概念只读返回中透传确定性鲜度状态（`fresh / source_changed / source_deleted`）。
- **明确不做**：Python、AGPL-3.0 代码、后台重型 LLM 推理/保鲜队列、新增 SQLite DDL 迁移、新增冗余审计接口、第二棵文档树或第二套路由、右栏「本文概念」格式异常红灯、MCP 写回、自动改写原始 `.md`。

---

## 二、前端壳层拓扑与三 SQLite 核心数据流（`02 / 03 / 06`）

### 1. 前端壳层与五大工作区拓扑（`v3.13` 定版）

```mermaid
flowchart LR
  THEME["antd-theme.ts + theme.css\nCheeses Mono 浅/深双主题 Token"] --> WORK["AppWorkspace.tsx\nHash Router / 切库隔离 / 未保存守卫"]
  WORK --> TOP["AppTopBar.tsx\n侧栏折叠 / 切库 / 面包屑 / 全局搜索 / 主题切换"]
  WORK --> SIDENAV["AppSideNav.tsx\n统一合并侧栏（主入口 + 可折叠二级区 + 底部设置与账号）"]
  SIDENAV --> HOST["MergedSubNavContext.tsx\n单一二级导航挂载宿主"]
  HOST -.->|"数据源"| DOC_TREE["DocumentTreeSidebar.tsx"]
  HOST -.->|"概念库"| DOM_TREE["GlossaryDomainSidebar.tsx"]
  HOST -.->|"设置"| SET_MENU["SettingsLayout.tsx（6 项菜单）"]
  WORK --> ROUTE["WorkspaceRouteContent.tsx"]
  ROUTE --> WS_SEARCH["SearchWorkbenchView.tsx"]
  ROUTE --> WS_DOCS["DocumentsView.tsx\nDocumentDetailView + HoverCard + MentionedPanel"]
  ROUTE --> WS_GLOSSARY["GlossaryWorkspace.tsx\nConceptCompactList + 详情 6 Tab"]
  ROUTE --> WS_GRAPH["GraphView.tsx → GraphCanvas.tsx"]
  ROUTE --> WS_GOV["ProposalsInboxView.tsx"]
  ROUTE --> WS_SET["McpPanel.tsx\nMcpQuickConnectCard + McpPreviewQueryCard + useMcpReturnFlow"]
```

### 2. 三 SQLite 物理分区与核心数据流

```mermaid
flowchart LR
  MD["原始 Markdown（永久只读）"] --> SCAN["单 Watcher + 扫描回调链\n1.引用刷新 → 2.向量增量（Embedding 已配即静默运行）"]
  SCAN --> IDX[".cheeses/index.sqlite\n文档/原段/FTS5/双链/ai_audit_logs"]
  SCAN --> VEC[".cheeses/vectors.sqlite\nFloat32Array 向量 + L0/L1 按需哈希缓存"]
  COL[".cheeses/collab.sqlite (2.3.0 零新 DDL)\n协作权威 + 旧表只读容错保留"]
  IDX & VEC --> PASS["domains/passages\n精确 FTS 硬短路 / 自然回忆向量补位"]
  IDX & VEC --> SUM["domains/summary（1A 按需即时生成 + 哈希缓存）\nignore_paths 黑名单 + PiiGuard + 单飞去重"]
  MD -.->|"只读行比对"| FRESH["domains/ontology（v3.11）\nevidence-freshness-pure + 保鲜重绑（L1 串行写）"]
  IDX --> FRESH
  PASS & SUM & FRESH --> WEB["Web 搜索 / 数据源 / 概念库（仅看需更新 + 原地 Diff + 记录 Tab）/ 设置 MCP（统一试查 + 近 50 条调用观测 + 只读 CLI）"]
  PASS & SUM & FRESH --> MCP["domains/mcp (9 只读工具)\npassage_exposure 目录授权 + 概念鲜度透传 + 排除隐藏"]
  IDX -.->|"GET /api/audit/logs?category=mcp_query"| WEB
```

- **物理存储分区（`.cheeses/` 强制 `.gitignore`，切库全隔离）**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`，入 Git）**：`ontology.yaml` 保留 `ignore_paths`（全站 AI 唯一目录黑名单）、`access_policy.passage_exposure`（MCP 目录授权）、`concept_types[] / alias_glossary[]`；旧 `access_policy.ai_processing` 读侧容忍不报错、不再写入生效。
  2. **协作权威库（`.cheeses/collab.sqlite`，永不自动删，schema `2.3.0`）**：承载组织账号、提案、修订历史、审计链、MCP 令牌；**`v3.10` 保留旧 `v3.7` 证据八表结构容错，零新 DDL 迁移、不破旧库备份恢复，运行态不再采集或读写**。
  3. **检索派生索引库（`.cheeses/index.sqlite`，随时可重建）**：承载文档、原段、FTS5 与双链发现；重建不碰 `collab.sqlite` 与 `vectors.sqlite`。
  4. **独立向量与按需缓存库（`.cheeses/vectors.sqlite`，`ADR-124 / ADR-132`）**：不进 `collab.sqlite`、不进 Git 与常规备份，切库隔离；存原段向量（`Float32Array` BLOB + Node 内存点积）与按 `passage_id + content_hash + model_id + prompt_ver + pii_policy_hash` 键控的 1A 按需 L0/L1 派生缓存（原文改写/删除/排除即时失效）。
  5. **本机私有安全层**：`.cheeses/local-security.json`（`0600`），存会话密钥、2 个模型槽位（对话模型 + Embedding 语义检索模型）与 PII 脱敏配置；兼容读取旧 `summary`/`discovery` 覆写与历史许可字段不丢配置、绝不入备份、零出域。
- **核心读写管道**：
  - **统一混合原段检索（`domains/passages`）**：`Stage 0` 查前可见性门禁（作者 + 黑名单 + MCP 侧叠加 `passage_exposure`）→ `Stage 1` 精确编号/版本硬短路走 FTS，自然回忆并行召回 FTS 与 `VectorRecallProvider` → `Stage 2` 同段/分散判定 + D4 实践优先校准 → `Stage 3` 正文按行切片 + 含 `library_id` 稳定游标。
  - **1A 按需即时摘要管道（`domains/summary`）**：请求触发 → 校验作者可见性与 `ignore_paths` 黑名单 → 校验 `vectors.sqlite#passage_summaries` 哈希缓存（命中毫秒返回）→ 未命中时同段单飞去重 + `PiiGuard` 脱敏 + 调用对话模型即时生成 L0/L1 → 写缓存返回（失败返回中文错误与可重试标记，零后台偷跑）。
  - **正式知识写入保护**：沿用 TALOS 三档风险门与 `CommandService.runExclusive` 6 道原子落盘关卡（含 `block-patcher` 双区保护与 SHA-256 哈希审计链）。

---

## 三、物理目录与自动化守卫红线（`04`）

```text
cheeses/
├── packages/shared/src/                 # Zod v4 共享契约（2 模型槽位 / 按需摘要 / passages / mcp；v3.11 新增 api/concept-freshness.ts）
├── apps/server/src/
│   ├── boot/                            # 库运行态装配（单 Watcher 扫描回调 + 按需摘要端口注入）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth / policy（2A 黑名单 + MCP passage_exposure）/ collab-sqlite* / vectors-sqlite* / command* / audit-chain
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── passages/                    # 【Rule 3 禁写】混合原段检索、共同线索与问题文件
│   │   ├── summary/                     # 【Rule 3 禁写】1A 按需即时生成 + 哈希缓存（summary-ondemand + summary-projection）
│   │   ├── ai/                          # 【Rule 3 禁写】共用底座（ai_runs/llm-client/PiiGuard/2 槽位 model-config）+ Embedding 静默增量队列
│   │   ├── mcp/                         # 【Rule 3 禁写】9 只读工具（透传概念鲜度）+ 目录授权门 + 助手视角试查
│   │   ├── documents/                   # 扫描回调链、自然引用、文档详情
│   │   ├── ontology/                    # 概念/域/关系 + v3.11 evidence-freshness-pure / evidence-freshness-service（经 boot 注入按需 L0 端口）
│   │   └── {org,governance,backup,discovery,search,system}/ # system 复用 GET /api/audit/logs?category=mcp_query 供 MCP 观测
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9；v3.11 仅新增 POST /api/concepts/:id/evidence/refresh）
└── apps/web/src/                        # 【Rule 5/6/7】Cheeses Mono 前端壳层与五大工作区
    ├── AppWorkspace.tsx                 # 主工作区外壳（路由、切库隔离、未保存守卫、MCP 往返协调）
    ├── lib/antd-theme.ts                # 全站唯一 AntD 6 Mono 黑白浅/深主题 Token 真身
    ├── styles/theme.css                 # 全局 CSS 变量与版式兜底样式
    ├── components/shell/                # AppSideNav（合并侧栏）/ AppTopBar / MergedSubNavContext / WorkspaceRouteContent
    └── features/
        ├── search/                      # SearchWorkbenchView（分段筛选、FTS/向量补位、按需摘要）
        ├── sources/                     # DocumentTreeSidebar / DocumentsView / DocumentDetailView / DocumentMentionedConceptsPanel / ConceptHoverCard
        ├── glossary/                    # GlossaryDomainSidebar / GlossaryWorkspace / ConceptCompactList / ConceptCompactRow / ConceptEvidenceSection
        ├── graph/                       # GraphView / GraphCanvas / graph-canvas-helpers
        ├── governance/                  # ProposalsInboxView（他人申请 / 我的申请审批队列）
        └── settings/                    # SettingsLayout（6 项）/ McpPanel / McpQuickConnectCard / McpPreviewQueryCard / useMcpReturnFlow
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件上限**：新/改业务源码 ≤ 400 行（目标 ≤ 380 行，同步清理 `FROZEN_FILES_OVER_380` 退役条目）、薄路由 ≤ 200 行。
- **`Rule 1–3`**：`core/` 禁反向导 `domains/*`；真身与备份磁盘原语走 `core/command` / `core/backup-fs`；`domains/{discovery,ai,mcp,org,passages,summary}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`domains/mcp → domains/passages` 单向只读，`ontology` 禁直导 `summary`）。
- **`Rule 6–9`**：AntD 主题与 `docs/UI-CHECKLIST.md` 守卫（`ui-hygiene`）；`Rule 8a` 锁死 MCP 9 只读工具白名单且 0 写工具；`Rule 9` 全路由鉴权审计与 `API_PATHS` 声明即必挂；`docs-hygiene` 守文档体积与路径。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（零新增依赖、零新表、零 DDL 迁移）**：`Node.js 22`（`>=22.0.0`，原生 `fetch` + `redirect: "error"` + `classifyEgress`）/ `Hono` / `zod v4` / `better-sqlite3`（FTS5 + `.cheeses/vectors.sqlite` `Float32Array` BLOB 内存点积）/ `drizzle-orm` / `chokidar` / `yaml` / `write-file-atomic` / `unified` + `remark-parse` + `remark-gfm`（前端只读富渲染，禁 `rehype-raw`）/ `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`check:reuse` + `Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + `mcp-adversarial` + 切库/旧库兼容/黑名单/按需竞态负例）+ `Playwright` 隔离双跑 + Linux/Windows 跨平台 CI + 浅深双主题与 1024px 人工终验。
