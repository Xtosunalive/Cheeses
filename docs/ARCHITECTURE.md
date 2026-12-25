# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.9 双链去噪、文档只读富渲染与 L0 简介预填`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话**无需读取外部控台仓 `D`，即可完整掌握 `v3.9`（轨道 A：承 `v3.8` 混合语义检索与 L0/L1/L2 分层投影，聚焦 AST 双链去噪、退役 `WakeupPanel`、`#145` Obsidian 风格只读富渲染与 L0 简介草稿预填，零新表、零新增 AI 写路由）的产品定位、三 SQLite 物理分区、模块边界与自动化守卫红线。
> **单源纪律**：本文件**在轨道 A 架构换版时同步更新**；需求剧本、存储不变量、交互与 MCP 契约、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/v3.9.md`](./releases/v3.9.md) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：原始 Markdown 永久只读，正式概念与关系经人确认落盘，MCP 严格只读。`v3.8` 按切线 1（`ADR-123`）先在 W1 整链退役旧 AI 概念治理管线（`ai.discovery`、`ai.wiki`、`assist.governance`），将默认落地页由「概念库」切至「搜索」，再立起**混合语义检索 + L0/L1/L2 只读分层投影 + MCP 目录授权与 9 只读工具**三块核心能力。
- **多端分工（4+1 顶层主入口：`搜索 → 数据源 → 概念库 → 图谱` + 底部 `设置`，0 新增顶层导航）**：
  - **`搜索`（第一主入口兼 `v3.8` 默认落地页）**：`<Segmented>` 切换 `全部 | 文档 | 原段 | 概念`；精确编号/版本（`exactTokens.length > 0`）硬短路走 FTS（100% 零噪零幻觉），自然回忆接 `.cheeses/vectors.sqlite` 向量混合补位（原段卡仅区分「精准匹配 / 语义补全」，不暴露裸分值，端点故障显式提示降级）；原段卡提供可选 L0/L1 折叠摘要与 100% L2 原文行号回源；右栏保留 `v3.7`「对照原文」与只读检查器。
  - **`数据源`**：作者隔离（`member_source_dirs[]`，直访他人 `404`）、文档属性折叠与真实行号、正反向自然引用、「对照原文」默认收起与按文件汇总的「问题文件」视图（对外状态对齐目录级 `passage_exposure`）；**`v3.9`（`#145` / `ADR-129`）将文档实时预览升级为 `remark-parse` + `remark-gfm` Obsidian 风格只读富渲染**（标题/GFM 表格/引用/Callout/列表/代码块/图片/行内排版），完整兼容概念浮卡、精确行号定位、搜索命中段落高亮、划词沉淀（自动预填原段已就绪 L0 简介草稿）与「Markdown 源码」切换。
  - **`概念库`（手工版 Glossary）**：保留左域树（含底部「概念类型 / 别名词典」全库配置）、双 Tab「概念｜关联资产」、概念详情 7 Tab、组卡/表格/分组多视角与 AST 双链待审（**`v3.9` 过滤锚点/子路径/嵌入与库内真实 `.md` 互链噪声，待确认抽屉/详情自动预填出处原段已就绪 L0 简介草稿，并整链退役 `WakeupPanel` 反向唤醒**）。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（永 0 未确认边）。
  - **`设置`**：`模型`（增独立「语义检索模型（Embedding）」槽位与可选摘要覆写）→ `隐私保护` → `语义编译`（允许范围、自动证据整理开关、Embedding 向量索引与 L0/L1 按库增量队列开关；W1 移除旧提炼/综述指令）→ `MCP`（多命名令牌 + **`v3.8` 按库目录授权树与「助手视角试查」**）→ `账号与组织` → `备份与恢复` → `运行日志`。
  - **外部 AI 客户端（MCP）**：`stdio` / `Streamable HTTP /mcp`，`Rule 8a` 由 7 扩至 **9 只读工具**（保留旧 7 概念工具零回归 + 新增 `search_passages` 400–600 字软上限与 `get_passage_context`，经 `detail_level: "l0"|"l1"|"l2"` 控层级），叠加按库目录授权 `passage_exposure`（默认关）与主动排除彻底隐藏（含 `get_source_excerpt` 存档摘录、向量、L0/L1），允许仅经 L1 受控只读投影透出已过四时点校验的可回源缺口（仍禁直查证据八表）。
- **明确不做**：Python、AGPL-3.0 代码、OpenViking 进程强绑定、`sqlite-vec` 原生 C++ 扩展、跨会话自动记忆/偏好提炼、MCP 写回、自动改写原始 `.md`、删除手工概念库/双链/图谱/旧 7 MCP 工具、`v4.0`（多库并发与统一身份）、`v4.1`（移动端）与非 Markdown 格式。

---

## 二、三 SQLite 物理分区与核心数据流（`02 / 03 / 06`）

```mermaid
flowchart LR
  MD["原始 Markdown（永久只读）"] --> SCAN["单 Watcher + 扫描回调链\n1.引用刷新 → 2.证据采集 → 3.向量/L0-L1 入队"]
  SCAN --> IDX[".cheeses/index.sqlite\n文档/原段/FTS5/双链"]
  SCAN --> COL[".cheeses/collab.sqlite (2.3.0)\n协作权威 + v3.7 历史证据八表"]
  SCAN --> VEC[".cheeses/vectors.sqlite (v3.8 新)\nFloat32Array 向量 + L0/L1 派生缓存"]
  IDX & VEC --> PASS["domains/passages\n精确 FTS 硬短路 / 自然回忆向量补位"]
  COL & VEC --> PROJ["L0/L1/L2 只读投影\n四时点权限 + 原文改写/排除即时失效\n+ v3.9 按行 L0 预填端口（ReadyL0AtLineLookup）"]
  PASS & PROJ --> WEB["Web 搜索 / 数据源（#145 富渲染 + 划词预填）/ 概念库（待确认预填）"]
  PASS & PROJ --> MCP["domains/mcp (9 只读工具)\npassage_exposure 目录授权 + 排除彻底隐藏"]
```

- **物理存储分区（`.cheeses/` 强制 `.gitignore`，切库全隔离）**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`，入 Git）**：`ontology.yaml` 保留 `concept_types[] / alias_glossary[]`，`v3.8` 新增可选 `access_policy.passage_exposure`（默认关，旧库零迁移）。
  2. **协作与历史证据权威库（`.cheeses/collab.sqlite`，永不自动删，schema `2.3.0`）**：承载组织账号、提案、修订历史、审计链、MCP 令牌及 `v3.7` 历史证据八表（`source_versions / evidence_records / evidence_groups / evidence_group_members / evidence_events / evidence_watermarks / source_sequence_counters / evidence_history_starts`），随整库快照进备份。
  3. **检索派生索引库（`.cheeses/index.sqlite`，随时可重建）**：承载文档、原段、FTS5 与双链发现。`v3.8 W1` 整链退役 `discovery_jobs / discovery_chunk_cache / synonym_clusters / pending_relations / wiki_drafts` 后，`sqlite-health.ts` 对旧库残留旧表容错不误判损坏；重建不碰 `collab.sqlite` 与 `vectors.sqlite`。
  4. **独立向量与分层派生库（`.cheeses/vectors.sqlite`，`v3.8` 新增，`ADR-124 / ADR-125`）**：不进 `collab.sqlite`、不进 Git 与常规备份；删除重建 `index.sqlite` 不重烧云端 Embedding API。存原段向量（`Float32Array` BLOB，Node 内存点积，零 `sqlite-vec`）及按 `content_hash + model_id + prompt_ver` 键控的 L0/L1 只读缓存与单飞异步队列（重启标 `interrupted` 禁偷跑；原文改写/删除/主动排除/撤权即时失效）。
  5. **本机私有安全层**：`.cheeses/local-security.json`（`0600` 权限，Windows 平台感知降级），存会话密钥、模型槽位（含 `embedding` 与可选 `summary`）、脱敏开关与 `ADR-122` 按库持久许可，绝不入备份、零出域。
- **核心读写管道**：
  - **统一混合原段检索（`domains/passages`）**：`Stage 0` 查前可见性门禁（作者 + 黑名单 + MCP 侧叠加 `passage_exposure`）→ `Stage 1` 精确编号/版本（`exactTokens.length > 0`）硬短路走 FTS，自然回忆并行召回 FTS 与 `VectorRecallProvider`（修复精确未短路与 `ranking.ts` 双字覆盖误杀语义命中两处暗坑）→ `Stage 2` 同段/分散判定 + D4 实践优先校准 → `Stage 3` 正文按行切片 + 可选 L0/L1 投影 + 含 `library_id` 稳定游标（端点故障显式返回降级码，MCP 侧叠加 400–600 字软上限）。
  - **正式知识写入保护**：沿用 TALOS 三档风险门（`A` 单人直行 / `B` Steward 提案 / `C` 仅 Owner，含 `passage_exposure` 与系统配置）与 `CommandService.runExclusive` 6 道原子落盘关卡（含 `block-patcher` 双区保护与 SHA-256 哈希审计链）。

---

## 三、物理目录与自动化守卫红线（`04`）

```text
cheeses/
├── packages/shared/src/                 # Zod v4 共享契约（entities / evidence / passages / mcp / api/*）
├── apps/server/src/
│   ├── boot/                            # 库运行态装配（含 vectors.sqlite 与增量队列、启动标 interrupted、单活切库门）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth / policy(含 passage_exposure) / validator* / collab-sqlite-* / sqlite-* / vectors-sqlite*(v3.8) / command* / audit-chain / backup-fs / passage-parser
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环；W1 移除 assist/】
│   │   ├── passages/                    # 【Rule 3 禁写】混合原段检索、共同线索与问题文件
│   │   ├── summary/                     # 【Rule 3 禁写】L0/L1/L2 分层投影（含按行只读 L0 预填）、按库增量许可与单飞队列
│   │   ├── ai/                          # 【Rule 3 禁写】共用底座(ai_runs/llm-client/PiiGuard/model-config) + Embedding 增量队列（W1 移除旧概念发现与 Wiki 起草）
│   │   ├── mcp/                         # 【Rule 3 禁写】9 只读工具（domains/mcp → domains/passages 单向只读边）+ 目录授权门 + 助手视角试查
│   │   ├── documents/                   # 扫描回调链（全库文档目标消歧注入 discovery）、自然引用、v3.7 历史证据采集/整理/只读知识包
│   │   └── {org,ontology,governance,backup,discovery,search,system}/ # ontology 仅声明 ReadyL0AtLineLookup 端口由 boot 装配，守 Rule 5c 无环；search 退役 wakeupConcept
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9；v3.9 增只读 GET /api/documents/:id/summary-at-line、移 wakeup）
└── apps/web/src/features/               # 【Rule 5/6/7】search（默认落地页） / sources（#145 AST 富渲染 + 划词 L0 预填） / glossary（待审 L0 预填，移 WakeupPanel） / governance / graph / settings
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件上限**：新/改业务源码 ≤ 400 行（目标 ≤ 380 行，W1 同步清理 `FROZEN_FILES_OVER_380` 退役条目）、薄路由 ≤ 200 行。
- **`Rule 1–3`**：`core/` 禁反向导 `domains/*`；真身与备份磁盘原语走 `core/command` / `core/backup-fs`；`domains/{discovery,ai,mcp,org,passages}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`domains/mcp → domains/passages` 单向只读，`passages` 禁反向导 `mcp / governance`）。
- **`Rule 6–9`**：AntD 主题与 `docs/UI-CHECKLIST.md` 守卫（`ui-hygiene`）；`Rule 8a` 锁死 MCP 9 只读工具白名单且 0 写工具；`v37-mcp-no-evidence.test.ts`（W4 修订）锁定 MCP 仅允许经 L1 受控只读投影、严禁直查证据八表；`Rule 9` 全路由鉴权审计；`docs-hygiene` 守文档体积与路径。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（`v3.9` 前端新增 `remark-parse` + `remark-gfm` 只读 AST 解析，零新表、零新增 AI 写路由）**：`Node.js 22`（`>=22.0.0`，原生 `fetch` 承担 `/embeddings` 与对话/摘要调用，强制 `redirect: "error"` + `classifyEgress`）/ `Hono` / `zod v4` / `better-sqlite3`（含 FTS5 + `.cheeses/vectors.sqlite` `Float32Array` BLOB 内存点积，覆写 `D9` `sqlite-vec` 预留）/ `drizzle-orm` / `chokidar` / `yaml` / `write-file-atomic` / `unified` + `remark-parse` + `remark-gfm`（前端只读富渲染，禁 `rehype-raw`）/ `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`check:reuse` + `Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + `mcp-adversarial` + 切库/恢复/降级负例）+ `Playwright` 隔离双跑 + Linux/Windows 跨平台 CI + 冻结摄影 11 题与脱敏大白话实测 + 浅深双主题人工终验。
