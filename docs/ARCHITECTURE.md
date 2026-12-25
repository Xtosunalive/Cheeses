# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.10 后台收敛、黑名单免许可与按需即时 AI`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话**无需读取外部控台仓 `D`，即可完整掌握 `v3.10`（轨道 A：模型槽位 3 合 2、删除「语义编译」子页、权限心智 5 合 2（2A 黑名单制）、整链退役 `v3.7` 重型历史证据链路、摘要与简介预填全面转 `1A` 按需即时生成 + 哈希缓存，零新表、零 DDL 迁移）的产品定位、三 SQLite 物理分区、模块边界与自动化守卫红线。
> **单源纪律**：本文件**在轨道 A 架构换版时同步更新**；需求剧本、存储不变量、交互与 MCP 契约、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/v3.10.md`](./releases/v3.10.md) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：原始 Markdown 永久只读，正式概念与关系经人确认落盘，MCP 严格只读。`v3.10`（`ADR-132`）彻底收敛后台复杂度：移除重型后台 LLM 队列、云端目录白名单与独立持续许可开关，全站 AI 送模统一只认「全局排除目录（黑名单）+ PII 隐私脱敏」；语义向量索引随 Embedding 模型保存自动静默增量运行；原段摘要与概念简介预填全面转向「1A 按需即时生成 + 哈希缓存」。
- **多端分工（4+1 顶层主入口：`搜索 → 数据源 → 概念库 → 图谱` + 底部 `设置`，0 新增顶层导航）**：
  - **`搜索`（第一主入口兼默认落地页）**：`<Segmented>` 切换 `全部 | 文档 | 原段 | 概念`；精确编号/版本（`exactTokens.length > 0`）硬短路走 FTS（100% 零噪零幻觉），自然回忆接 `.cheeses/vectors.sqlite` 向量混合补位（原段卡仅区分「精准匹配 / 语义补全」，不暴露裸分值，端点故障显式提示降级）；原段卡提供按需折叠「AI 摘要」（点开命中缓存秒出，未命中现场生成眼前一段 L0/L1 并缓存，失败出中文提示 + 重试）与 100% L2 原文行号回源；右栏保留只读文档检查器（**`v3.10` 整链移除 `v3.7`「对照原文」**）。
  - **`数据源`**：作者隔离（`member_source_dirs[]`，直访他人 `404`）、文档属性折叠与真实行号、正反向自然引用、按文件汇总的「问题文件」视图与 `#145` Obsidian 风格只读富渲染（远程图点击加载、本地附件占位、概念浮卡、行号定位、搜索高亮、划词沉淀与源码切换）；划词新建概念抽屉在配好对话模型且文档未排除时自动静默按需生成 L0 简介草稿（缓存秒出/现场生成 1–2 秒，用户先打字作废，旁留「重新生成」纯图标）；**`v3.10` 移除引用区「对照原文」**。
  - **`概念库`（手工版 Glossary，本版冻结维护）**：保留左域树（含底部「概念类型 / 别名词典」全库配置）、双 Tab「概念｜关联资产」、概念详情 7 Tab、组卡/表格/分组多视角与去噪后的 AST 双链待审；待确认概念打开瞬间同步接入 1A 按需即时 L0 简介预填与「重新生成」纯图标。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（永 0 未确认边）。
  - **`设置`（`v3.10` 从 7 项瘦身至 6 项）**：**`模型与索引`**（2 槽位：对话模型 + 语义检索模型 Embedding，配好保存即自动开启静默增量向量索引，并入向量索引状态与「立即更新」）→ `隐私保护`（PII 脱敏）→ `MCP`（多命名令牌 + 独立保留按库「目录授权树」与「助手视角试查」）→ `账号与组织` → `备份与恢复` → `运行日志`（**整链删除「语义编译」子页及后台 LLM 队列与白名单卡**）。
  - **外部 AI 客户端（MCP）**：`stdio` / `Streamable HTTP /mcp`，`Rule 8a` 锁定 **9 只读工具**（旧 7 概念工具 + `search_passages` / `get_passage_context`），叠加按库目录授权 `passage_exposure`（默认关）与主动排除彻底隐藏；**`v3.10` 同步清空 MCP `l1_gaps` 证据缺口依赖**。
- **明确不做**：Python、AGPL-3.0 代码、OpenViking 进程强绑定、`sqlite-vec` 原生 C++ 扩展、后台批量 LLM 摘要/证据整理队列、云端 AI 目录白名单、新增 SQLite DDL 迁移、MCP 写回、自动改写原始 `.md`、删除手工概念库/双链/图谱/9 MCP 工具。

---

## 二、三 SQLite 物理分区与核心数据流（`02 / 03 / 06`）

```mermaid
flowchart LR
  MD["原始 Markdown（永久只读）"] --> SCAN["单 Watcher + 扫描回调链\n1.引用刷新 → 2.向量增量（Embedding 已配即静默运行）"]
  SCAN --> IDX[".cheeses/index.sqlite\n文档/原段/FTS5/双链"]
  SCAN --> VEC[".cheeses/vectors.sqlite\nFloat32Array 向量 + L0/L1 按需哈希缓存"]
  COL[".cheeses/collab.sqlite (2.3.0 零新 DDL)\n协作权威 + 旧证据表只读容错保留"]
  IDX & VEC --> PASS["domains/passages\n精确 FTS 硬短路 / 自然回忆向量补位"]
  IDX & VEC --> SUM["domains/summary（1A 按需即时生成 + 哈希缓存）\nignore_paths 黑名单 + PiiGuard + 单飞去重"]
  PASS & SUM --> WEB["Web 搜索（按需摘要）/ 数据源（#145 + 划词预填）/ 概念库（待确认预填）"]
  PASS & SUM --> MCP["domains/mcp (9 只读工具)\npassage_exposure 目录授权 + 排除隐藏（零 l1_gaps）"]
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
├── packages/shared/src/                 # Zod v4 共享契约（2 模型槽位 / 按需摘要请求与响应 / passages / mcp；W1 移除 evidence*）
├── apps/server/src/
│   ├── boot/                            # 库运行态装配（移除 evidence-capture/organize 与 summary-queue 后台回调）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth / policy（2A 黑名单 + MCP passage_exposure）/ collab-sqlite* / vectors-sqlite* / command* / audit-chain
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── passages/                    # 【Rule 3 禁写】混合原段检索、共同线索与问题文件
│   │   ├── summary/                     # 【Rule 3 禁写】1A 按需即时生成 + 哈希缓存（summary-ondemand + summary-projection，移除 summary-queue/consent 与 l1_gaps）
│   │   ├── ai/                          # 【Rule 3 禁写】共用底座（ai_runs/llm-client/PiiGuard/2 槽位 model-config）+ Embedding 静默增量队列
│   │   ├── mcp/                         # 【Rule 3 禁写】9 只读工具 + 目录授权门 + 助手视角试查（清空 l1_gaps）
│   │   ├── documents/                   # 扫描回调链、自然引用、文档详情（W1 移除全部 evidence-* 文件）
│   │   └── {org,ontology,governance,backup,discovery,search,system}/ # ontology 经 boot 注入按需/缓存 L0 端口，守 Rule 5c 无环
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9；W1 移 evidence-pack/organize/summary-queue，W3 增按需生成路由）
└── apps/web/src/features/               # 【Rule 5/6/7】search（按需折叠摘要，移对照原文） / sources（#145 + 划词按需预填，移对照原文） / glossary（待审按需预填） / graph / settings（6 项，移 AiDiscoveryPanel）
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
