# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`0.2 治理增强`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如 `zcode` 或多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握系统定位、核心对象与状态机、物理目录模块化约束、7 条自动化守卫红线与 `0.2` 技术栈。
> **单源纪律**：本文件**仅在大版本换版时更新一次**；高频易变的需求剧本、存储 DDL、接口动作、AntD 6 组件铁律与 ADR 细节一律以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本单 [`docs/releases/v0.2.md`](./releases/v0.2.md) 为唯一真身。

---

## 一、产品定位与双端分工（`00`）

- **定位**：单人本机离线运行（硬锁回环 `127.0.0.1`）的个人可信知识本体工作台——本地纯文本文件（YAML + Markdown）为唯一权威真身，本机 `SQLite + FTS5`（`better-sqlite3`，`ADR-041` 选 B，`1.1+` 评估 `node:sqlite`）派生索引随时自愈重建；**`0.2` 严守零 AI SDK、零联网、零数据出域**。
- **双端分工**：
  - **Obsidian**：撰写/修改原始 `.md`、书写 `[[双链]]`、编辑概念页自由正文（`## 说明与思考`）、删除已落盘概念页、自控本地 Git。
  - **`cheeses` Web 3 主视图工作台（按 `ADR-042~046` 瘦身定型）**：**左侧 1:1 `auto-ontology` `NavRail`（`48px → 180px` 悬停展开、零角标）+ 概念库（4 维分组 + 独立分框阅读/编辑态 + 出处按文档聚合 + FTS5 反向唤醒）/ 图谱（轻量 SVG 无假边）/ 文档库（1:1 `auto-ontology` `BackPanelLayout + DataTree` `300px` 可折叠目录树 + 底部默认收起「已排除目录」原生拖拽排除 + 3 列精简活跃表 + 打开文件顶栏仅显目录 + 按行号消歧高亮与划词多候选）**；**不手造排版/卡片薄壳**，直接复用 AntD 6 原生 `Typography / Card / Descriptions`，把 `auto-ontology` 4 阶文字对比色与组件默认参数锁死在 `apps/web/src/lib/antd-theme.ts`，并由 `Rule 7` 守卫自动拦截散装字号样式，配顶栏全局悬浮 `⌘K` 与极简同步状态图标（方案 A）。**严禁改写或复制任何原始 `.md`。**
  - **路线与后移池（`ADR-042` 路线 1）**：`0.2`（`M4–M6`）收官后**直接进入 `1.0（AI + MCP）`**；外部只读源挂载、`simple-git` 自动提交与回退 UI、多文件 `.tmp` 回滚、`jsdiff` 双栏合并、`Sigma.js v3` + BFS、「筛选与规则」与「设置」大页、`partial/retired` 合并流、1,000 篇独立压测、`node:sqlite` 驱动迁移统一后移至 **`1.1+（按需扩展池）`**。

---

## 二、核心领域对象与正交状态机（`02 / 03`）

- **核心 3 对象 + 治理扩展 + 内嵌证据（零独立 Provenance 表，100% 兼容 `0.1` 真身）**：
  1. **`SourceDocument`**（基线在 `ontology/sources.yaml`，新增可选 `source_root` 默认 `"default"`）：
     - **三维正交状态（绝不互覆）**：`excluded_by_blacklist`（黑名单位）× `mount_status`（`mounted | unmounted` 外部源挂载位）× `sync_status`（`synced | drifted`）；移出黑名单或重新挂载后按最新磁盘哈希精确重算，绝不吞掉未核对漂移；同哈希改名保 UUID，真正删除自动清退且保留概念。
  2. **`Concept`**（真身在 `concepts/<slug>[-<shortId>].md`）：
     - 主键永远是不可变 UUID；`0.2` 取消同域同名 `422` 硬拦截改软提醒放行并短 ID 防撞文件名，文档内按 `evidence[].locator` 行号精确消歧；
     - 状态机：`pending`（派生缓冲，可确认落盘 `certified` / `partial`，或「忽略」写 `decisions.yaml`）→ `certified / partial` → `retired`（**纯停用 `replaced_by: null` 可「重新启用」回 `active`**；**合并停用 `replaced_by: target_id` 不可逆留史，整库反悔走 Git 回退**）；坏 YAML 独立标 `invalid` 精准报行号只读保护。
  3. **`Relation`**（唯一真身 `ontology/relations.yaml`）：仅允许在 `active` 已确认/部分确认概念间人工建立，拒连 `retired` 引导 `replaced_by`；`BROADER` 严格 DAG 无环（`VAL-02`）；严禁共现/同标签假边；删概念页自动级联清悬空边。
  4. **治理扩展对象**：多知识域 `domains[]`、标签色板 `tags[]`、逻辑外部只读源 `source_roots[]`、目录黑名单 `ignore_paths[]`（均在 `ontology/ontology.yaml`，**零本机绝对路径**）；自动归类规则与 Delta Undo 批次（`ontology/rules.yaml`）。
- **主流程闭环（`0.2` 精干交付）**：`chokidar` 实时监听（防抖 + `unlink 100ms` + 自写抑制 + 无变化补跑去重 + 排除目录过滤）→ 自动漂移/改名追踪/清退/级联清理 → 只读 AST 双链（跳过已有活跃概念与已绑定行）/ FTS5 反向唤醒 → `SQLite + FTS5` 自动同步与损坏自愈 → 3 入口独立分框工作台 → `Command` 串行安全落盘关卡（沙箱 → `VAL-01~06` → `409` 防覆盖 → 原子落盘 → SQLite 单事务刷新）。（多根外部源、`jsdiff` 双栏合并、多文件 `.tmp` 回滚、`simple-git` 自动提交与规则引擎已按 `ADR-042` 移入 `1.1+` 按需扩展池。）

---

## 三、分层架构、物理路径模块化约束与 6 条自动化守卫（`04`）

### 3.1 四层本地存储分区与四个唯一入口
- **四个唯一入口**：`Loader`（严格解析与行号报错）/ `Identity`（UUID 与短 ID 防撞）/ `Command`（6 关串行队列唯一写盘）/ `Query`（默认不变量过滤与 FTS5/WebGL 投影）。
- **四层物理存储**：
  1. 主库与外部只读原始文档区（多根白名单 `realpath` 沙箱，外部源严禁写，`403` 硬拦截）；
  2. 主库结构真身区 `ontology/{ontology,rules,relations,sources,decisions}.yaml`（入 Git，零本机绝对路径）；
  3. 主库概念内容真身区 `concepts/*.md`（入 Git，含 `## 要点` 区块级替换保护自由正文）；
  4. 本机私有运行层 `.cheeses/{index.sqlite,local-mounts.yaml,audit.jsonl}`（**强制 `.gitignore`，绝不入 Git**）。

### 3.2 物理路径模块化约束（便于多 Agent 并行与 PR Review）

```text
cheeses/
├── AGENTS.md                        # AI 施工宪章（优先级最高）
├── docs/
│   ├── ARCHITECTURE.md              # 本文件（0.2 单仓架构与技术栈总览）
│   ├── releases/v0.2.md             # 0.2 范围、多 Agent 任务书与人工验收单（v0.1.md 冻结只读）
│   ├── contracts/{01,06,07,12}.md   # 4 份单源活契约（唯一可写真身）
│   └── archive/                     # 0.1 初期旧 3+2 归档（只读）
├── packages/shared/src/             # 共享类型、错误码注册表与 Zod 契约（零 I/O）
├── apps/server/src/
│   ├── boot/                        # fail-closed 自检 + 多根白名单沙箱 + local-mounts 加载
│   ├── core/                        # 底座原子：loader / block-patcher / validator / tx-writer / git-history / audit-log / command / sqlite-store / normalize
│   ├── domains/                     # 垂直域切片（每域仅经 index.ts 暴露门面）：documents / discovery / ontology / rules / system
│   └── routes/                      # 薄 Hono 路由（与域 1:1，单文件 ≤ 200 行，禁直引底层库）
├── apps/web/src/
│   ├── styles/                      # 仅保留 8 色概念高亮色板与极简排版（废除双套手抄主题色与 .t-13/.t-16）
│   ├── lib/                         # antd-theme.ts（原生 cssVar 单源）、api-client、status-display
│   ├── components/shell/            # 薄外壳（auto-ontology NavRail / 悬浮 ⌘K Modal / 极简同步图标 Popover / ObsidianFileActions）
│   └── features/                    # 3 入口特征切片（严禁互相深导）：concepts / documents / graph / search
└── tests/                           # e2e/（Playwright 黄金剧本 + api-e2e）
```

- **单文件可 Review 上限**：单个业务文件/前端组件原则 **≤ 400 行**（薄路由 ≤ 200 行）。

### 3.3 七条自动化守卫红线（`architecture-boundaries.test.ts` + `knip` 每次 CI 强制拦截）
1. `core/*` 严禁反向导入 `domains/*`；
2. `domains/*` 严禁绕过 `core/command`（含 `tx-writer`）写磁盘；
3. `domains/discovery` 严禁导入 `core/command`（物理保证发现/预览/唤醒零写权）；
4. `apps/web` 严禁导入 `apps/server` 非 `type` 运行时代码；
5. **物理模块封装红线**：`domains/<A>` 禁深导 `domains/<B>/*` 私有文件，`features/<A>` 禁深导 `features/<B>/*` 私有组件，`routes/*` 禁直引 `fs / better-sqlite3 / simple-git`；
6. **前端单源样式与死代码红线**：`apps/web/src` 禁出现 `.t-13 / .t-16` 与 `bg-[var(--` / `text-[var(--` 双套漂移写法，`knip` 要求 0 死依赖、0 死导出；
7. **前端排版防漂移红线（`M5` 起强制生效，`ADR-043`）**：`apps/web/src` 清零并禁止 `.t-12 / .t-14 / .t-18` 及业务组件硬编码 `fontSize:` / `text-[...px]`（白名单仅放行 `GraphCanvas.tsx` SVG 与 `antd-theme.ts`），统一走 AntD 6 原生 `Typography` + `antd-theme.ts` 全局主题。

---

## 四、`0.2` 技术栈与分期红线（`05`）

- **后端（`0.2` 精干实装）**：`Node.js 22 LTS` + `Hono` + `Zod (.strict())` + `better-sqlite3` + `drizzle-orm` + `SQLite FTS5` + `chokidar` + `eemeli/yaml` + `write-file-atomic` + `unified / remark` + `graphology / graphology-dag`（`simple-git` 与 `jsdiff` 归 `1.1+` 按需扩展池）。
- **前端（Ant Design 6 + `auto-ontology` 空间骨架）**：`React 19` + `Vite` + **`Ant Design 6（antd + @ant-design/icons）`**（原生 `Layout/Splitter/Dropdown/Collapse/Form/Form.List/Select(tags)/AutoComplete/Modal/Drawer/Popover/App.useApp()/Segmented/Card/Descriptions/Tabs/Table/Popconfirm/Typography/Tooltip`）+ 1:1 `auto-ontology` `NavRail` 与 `BackPanelLayout + DataTree` + AntD 原生 `cssVar` / `useToken()` + `Tailwind CSS v4`（严格仅布局间距）+ `@tanstack/react-query`（`Sigma.js v3 + d3-force` 归 `1.1+` 按需扩展池）。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（含 7 条红线、路由巡检、错误码查重）+ `Playwright` + 一键 `pnpm verify` + `.github/workflows/ci.yml`（分级 3 Job）。
- **明确延后至 `1.0`（`0.2` 严禁提前安装）**：LLM SDK、`term_families` 语义归族、LLM Wiki 编译、多人权限认证、MCP Server、整包备份恢复与 Apache Ossie 导出。
- **永久禁止**：Postgres / pgvector / Redis / Neo4j / Docker 多容器 / 双语言后端 / 重型 Agent 框架 / `cmdk` 与手搓 UI 轮子。
