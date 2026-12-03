# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话**无需读取外部控台仓 `D`，即可完整掌握系统定位、核心对象与状态机、分层架构、4 条依赖红线与分期技术栈。  
> **单源纪律**：本文件**仅在大版本换版（`0.1 → 0.2 → 1.0`）时更新一次**；高频易变的需求剧本、存储字段、接口动作与决策细节一律以 [`docs/contracts/`](./contracts/) 4 份活契约与当前版本单 [`docs/releases/v0.1.md`](./releases/v0.1.md) 为唯一真身，本页绝不复抄易变清单或数量。

---

## 一、产品定位与双端分工（`00`）

- **定位**：单人本机运行（默认回环 `127.0.0.1`）的个人可信知识本体工作台——本地纯文本文件（YAML + Markdown）为唯一权威真身，派生索引随时可清空重建。
- **双端分工**：
  - **Obsidian**：撰写/修改原始 `.md`、书写 `[[双链]]`、编辑概念页自由正文（`## 说明与思考`）、删除已落盘概念页、自控本地 Git。
  - **`cheeses` Web 工作台**：只读纳管原文目录、双链发现与划词建卡、结构化提炼（`summary` / `## 要点` / 自由属性 / 标签）、人工建立显式关系、只读图谱浏览与源漂移基线核对。**严禁改写或复制原始 `.md`，且不提供删除概念页按钮。**

---

## 二、核心领域对象与状态机（`02 / 03`）

- **核心 3 对象 + 内嵌证据（零独立 Provenance 表）**：
  1. **`SourceDocument`**（活跃基线在 `ontology/sources.yaml`）：只读纳管非产物 `.md`。
     - 状态机：`synced`（与磁盘 `sha256` 一致） ↔ `drifted`（原文修改，核对更新基线回 `synced`）；磁盘缺失时扫盘自动清退且保留概念，同哈希移动自动保 UUID。
  2. **`Concept`**（真身在 `concepts/<slug>.md`）：含 `summary`、`## 要点`、自由属性、标签与内嵌 `evidence[]`。
     - 状态机：内存态 `pending`（`[[双链]]` 发现，可「确认并落盘」→ `certified`，或「忽略」写入 `ontology/decisions.yaml` 永久驳回指纹）；已落盘手改坏 YAML 隔离标为 `invalid`（精确报文件/行号/键名，禁盲覆写）。
  3. **`Relation`**（唯一真身在 `ontology/relations.yaml`）：仅允许在 `certified` 概念间由人工显式建立（含 `BROADER` 上下位与语义关系），严禁同标签/共现假边；删概念页自动级联清悬空边。
- **主流程闭环**：登记/扫盘比对 `sha256` → AST 提取 `[[双链]]` 过滤驳回指纹产内存 `pending` → 人工确认/划词建卡经 `Command` 4 关原子落盘 → 人工建立显式关系 → 只读图谱与检索消费 → 随时一键重建派生索引。

---

## 三、分层系统架构与四条单向依赖红线（`04`）

### 3.1 逻辑分层与四个唯一入口

```text
1. 客户端层     Obsidian（原文/概念自由正文） + Web 三视图（概念库 / 图谱 / 文档库）
        │
2. 接入与安全   启动期 fail-closed 配置自检 → Hono 本地 HTTP 网关（127.0.0.1）→ realpath 路径沙箱
        │
3. 核心服务层   四个唯一入口：
                - Loader  （严格 YAML/MD 解析、行号定位、## 要点 解析）
                - Identity（UUID 铸造与概念文件名防撞）
                - Command （4 关单文件原子写、写前 sha256 409 防覆盖、级联清理）
                - Query   （默认不变量过滤、检索与 1 跳图投影）
                编排服务：Validator（VAL-01~05 + BROADER 判环） / Scan / ReadModelStore
        │
4. 可替换发现器 DiscovererPort（零真身写权）→ 0.1 内置 remark AST 双链（0.2 规则 / 1.0 LLM 接缝）
        │
5. 本地存储分区 区 1：原始文档区（排除 concepts/、ontology/、隐藏目录，只读）
                区 2：正式真身区（ontology/*.yaml + concepts/*.md）
```

### 3.2 代码库切片与四条单向依赖红线（`architecture-boundaries.test.ts` 自动守门）

```text
cheeses/
├── AGENTS.md                        # AI 施工宪章与提交前必跑门禁
├── docs/
│   ├── ARCHITECTURE.md              # 本文件（单仓架构与技术栈总览，大版本换版更新）
│   ├── releases/v0.1.md             # 当期范围与人工验收单（开 0.2 新建 v0.2.md）
│   ├── contracts/{01,06,07,12}.md   # 4 份高频活契约（随功能 PR 同仓原子同步）
│   └── archive/                     # 0.1 初期旧 3+2 拼接底稿（永久只读）
├── packages/shared/src/             # 共享类型与 Zod 契约（零 I/O）
├── apps/server/src/                 # boot / core / domains（documents, discovery, ontology, system）/ routes
└── apps/web/src/                    # styles / lib / components（ui, shell）/ features（concepts, documents, graph）
```

1. `core/*` 严禁反向导入 `domains/*`；
2. `domains/*` 严禁绕过 `core/command` 写磁盘；
3. `domains/discovery` 严禁导入 `core/command`（物理保证发现器零写权）；
4. `apps/web` 严禁导入 `apps/server` 非 `type` 运行时代码。

---

## 四、技术栈与分期演进边界（`05`）

### 4.1 当前版本（`0.1`）选定技术栈
- **工程与运行时**：`pnpm` Monorepo + `Node.js 22 LTS` + `TypeScript`（单进程启动 `pnpm dev`）
- **后端**：`Hono` + `Zod (.strict())` + `eemeli/yaml`（`uniqueKeys: true`）+ `write-file-atomic` + `unified / remark` AST + `graphology / graphology-dag` + **进程内纯内存 `ReadModelStore`**
- **前端**：`React 19` + `Vite` + **`Ant Design 6（antd + @ant-design/icons）`**（单源主题 `antd-theme.ts`）+ `Tailwind CSS`（仅布局间距）+ `@tanstack/react-query` + 轻量 SVG 全图/1 跳画布
- **质量与 CI**：`Biome` + `Vitest` + `Playwright` + `.github/workflows/ci.yml`

### 4.2 后续大版本演进接缝（未入当期版本严禁提前安装）
- **`0.2`（治理增强，`M4–M7`）**：原地替换 `ReadModelStore` 为 `better-sqlite3 + drizzle-orm + FTS5`；引入 `chokidar` 实时监听、`simple-git` 自动账本、`Sigma.js v3` 大图画布、多知识域同名共存（`ADR-029`）、规则/版本历史视图与 `knip/doppel-ts/jscpd`。
- **`1.0`（开放生态与 AI，`M8–M11`）**：激活 `AuthContext` 与 `Domain.ai_accessible` 出域边界，引入两阶段受控 LLM 抽取（候选仍须人工审核）、MCP Server、整包备份恢复与 Apache Ossie 互操作。
- **永久不引入**：外置重型数据库/Docker 多容器（Postgres/Neo4j/Redis）、双语言后端（Python+FastAPI）、重型 Agent 框架。
