# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v1.0 第一版交付` + `v1.1 视觉基线收口` + `v1.2 概念库分组视图`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握系统定位、核心对象与状态机、4+1 权限隔离门、文件级物理目录模块化约束、8 条自动化守卫红线与 `v1.0 / v1.1 / v1.2` 技术栈。
> **单源纪律**：本文件**仅在大版本换版时更新一次**；高频易变的需求剧本、存储 DDL、接口动作、AntD 6 视觉细则与 ADR 台账一律以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本单 [`docs/releases/v1.2.md`](./releases/v1.2.md) 为唯一真身。

---

## 一、产品定位、双端分工与演进边界（`00 / 01`）

- **定位**：单人本机运行（硬锁回环 `127.0.0.1`）的个人可信知识治理与受控 AI / MCP 消费工作台——本地纯文本文件（YAML + Markdown）为唯一权威真身，本机 `SQLite + FTS5`（`better-sqlite3`）派生读模型随时自愈重建；**默认零出域（`ai_accessible: false`）**，按生长型逻辑知识域显式授权后，按需触发两阶段受控 LLM 发现与 LLM Wiki 正文起草，并通过安全加固的标准本机 MCP 只读服务供给外部 AI 客户端消费。
- **双端与消费分工**：
  - **Obsidian**：撰写/修改原始 `.md`、书写 `[[双链]]`、编辑概念页自由正文（`## 说明与思考`）、删除已落盘概念页、自控本地 Git。
  - **`cheeses` Web 工作台（3 业务主视图 + 底部 1:1 `auto-ontology` 极简单职责「设置」）**：
    - 顶栏**正式退役同步状态图标（`ADR-054`）**，右端仅留全局悬浮搜索（`v1.2` 起为 `Search` 纯图标按钮，`ADR-068` ⑨）与主题切换；
    - 3 业务主视图：**概念库**（`v1.2` 分组视图：吸顶胶囊控制舱〔搜索 + 标签 + 分组视角 `Dropdown`〕+ 组卡网格 + 概念小卡就地展开 + 近全屏浏览弹窗 + 待确认 / 格式异常紧凑行列表 + 状态灯全站收敛，`ADR-068`；独立分框阅读/编辑态 + `key={conceptId}` 防串态 + 原地同义词归并折叠组 / 候选关系待审 / LLM Wiki 单编辑草稿框）、**图谱**（轻量 SVG 无假边，0 渲染未确认边）、**文档库**（1:1 `BackPanelLayout + DataTree` + 底部「已排除目录」拖拽排除 + 按行消歧 8 色高亮与划词多候选 + 单页/目录按需「AI 发现」+ `#/documents?dir=` 目录深链）；
    - 左侧 `NavRail` 底部齿轮入口 **「设置」单职责子页（`ADR-056 / ADR-058 / ADR-064`）**：M8 含 `知识域`（6 色圆角卡 + 一键 `AI / MCP` 授权 + 点卡直进 `#/settings/zones/:id` 详情页）、`隐私保护`（保护开关与处理方式 / 保护内容清单 / 例外放行白名单 3 卡 + 扫描自动只读 `PII` 标记，关闭保留既有标记）、`模型`（支持页面直接配置统一默认模型与按任务「指定模型」写入 `0600` `local-security.json#ai_models`，兼容 `.env` 并原地测试连通）、`运行日志`（运行维护 / 文件同步 / AI 审计 3 卡：`ADR-067` 按通用语义拆卡，AI 审计含子类筛选、审计保留天数与兜底校准重建）；M9 挂出 `语义编译`（编译状态 / 策略开关 / 概念提炼指令 / 概念综述指令 4 卡，各带内置规则折叠）；M10 挂出 `MCP`（开放范围 / 只读工具 / 访问令牌与配置 / 可答性预检 4 卡）；`v1.1` 起设置页一卡一类、多卡页面带短卡名（`ADR-064`）。
  - **外部 AI 客户端（Claude / Cursor / Antigravity 等）**：经 `stdio` 或本机回环 `POST /mcp`（强制 `Origin/Host` + 本机随机 Bearer 令牌）仅调用 7 个只读工具（结构性 0 写工具），Web 端不造聊天问答页。
- **后移分流（`ADR-048`，严禁夹带进 `1.0`）**：
  - **`1.1+`（单人本机按需增强池）**：外部只读源挂载、`simple-git` 自动提交与回退 UI、多文件 `.tmp` 回滚、`jsdiff` 双栏合并、`Sigma.js v3` + BFS、独立「筛选与规则（Delta Undo）」页、独立标签色板页、`partial / retired` 合并流、1,000 篇独立压测、`node:sqlite` 迁移、Apache Ossie 双向交换、Web 聊天问答页、关系类型配置 UI、按域/标签推荐自由属性软模板、Splink 归族、断点引擎、375px 手机端与完整读屏改造；
  - **`2.0`（多人协作、服务化与整包容灾）**：多人投递与三角色（`Contributor`）、服务化部署、动态动作风险策略、防篡改哈希审计链、整包 `sha256` 备份恢复（集合等价校验、`check/run` 两段式、`.partial` 重命名）。

---

## 二、核心领域对象、生长型本体与 4+1 权限隔离门（`02 / 03`）

- **核心 3 对象 + 渐进式生长型治理（`ADR-049`）**：
  1. **`SourceDocument`**（基线 `ontology/sources.yaml`）：二维正交状态 `excluded_by_blacklist × sync_status (synced | drifted)` + 逻辑归属计算态 `resolved_domain_ids[]` & `ai_accessible_all`；同哈希移动保 UUID，真删清退且保概念，严禁改写或复制原文；
  2. **`Concept`**（真身 `concepts/<slug>[-<shortId>].md`）：主键永远是不可变 UUID，同名 `200` 软提醒放行并短 ID 防撞，按 `evidence[].locator` 行号精确消歧；`## 要点` 与 `## 说明与思考` 双区受 `block-patcher` 保护互不破坏；
  3. **`Relation`**（唯一真身 `ontology/relations.yaml`）：支持在 `ontology.yaml#relation_types` 追加自定义关系类型与 `acyclic / ai_candidate` 轻开关（`VAL-02` 泛化至全部 `acyclic: true` 关系类型）；仅允许 `active + certified` 端点落盘，严守无假边律；
  4. **生长型逻辑知识域（`Domain / Zone`）**：按 **`match_tags[]`（概念 `tags` + 原文 `source_tags[]`）+ 概念归属 + 可选 `linked_doc_ids / linked_dir_prefixes`** 多维多对多关联（取消物理路径互斥），文档与概念授权遵循 **多域全授权 Fail-Closed**（至少命中 1 个授权域且不落入任何未授权私有域）；
  5. **本机派生 AI 提案与可过期审计（全存 `.cheeses/index.sqlite`，绝不入 Git）**：`ai_runs / pending_concepts / synonym_clusters / pending_relations / wiki_drafts / ai_audit_logs`；`decisions.yaml` 同时支持概念与关系两类永久驳回指纹。
- **4+1 权限隔离门（`ADR-050`，`AuthContext` 激活 `LocalOwner / AIConsumer`）**：
  1. **网关门**：Web 写入口硬锁 `127.0.0.1` 注入 `LocalOwner`；`POST /mcp` 强验 `Origin/Host`（`403`）+ 本机随机 Bearer 令牌（`401` 严拒不降级）注入 `AIConsumer`；`stdio` 绑定 `AIConsumer`；
  2. **API 门**：所有 HTTP 写路由必过 Zod v4 `.strict()` + `AuthContext === LocalOwner` + `Command` 5 道关卡；物理禁止 `domains/{discovery,ai,mcp}` 导入 `core/command`；
  3. **AI 工具门**：MCP 结构性仅注册 7 个只读工具（0 写工具，移除旧 `ask_question`）；LLM Schema 禁含权限字段、输入过不可信数据围栏、坏 JSON 回喂重试最多 1 次、`VAL-08` 字节级原文与上下文端点硬门、产出必须人工确认落盘；
  4. **数据门**：知识域默认 `ai_accessible: false`；MCP 读侧查前过滤谓词 `lifecycle='active' AND certification='certified' AND format_status='valid' AND ai_accessible_all=1`，先过滤再计数分页，越权与不存在统一返 `NOT_FOUND`；
  5. **出域与落盘门**：云端发送前走设置页 PII 策略开关（4 项内置 + 结构化个人敏感项 + 白名单；默认单次内存可逆脱敏还原不落占位符 / 严格自动跳过，无阻塞大弹窗），密钥存本机 `0600` `.cheeses/local-security.json#ai_models` 或 `.env` 经 `pino redact` 出口脱敏；写盘强验 `file_sha256` + `draft_sha256`（CAS）防 `409`。

---

## 三、物理目录模块化约束与 8 条自动化守卫（`04`）

### 3.1 三层物理分区 + 环境密钥层
1. 主库原始文档区（只读纳管，叠加系统硬排除与 `ignore_paths`）；
2. 主库正式真身区：`ontology/{ontology,relations,sources,decisions}.yaml` + `concepts/*.md`（入 Git，零绝对路径、零密钥、零 PII 白名单、零未确认 AI 提案）；
3. 本机私有运行层（强制 `.gitignore`）：`.cheeses/index.sqlite` + `.cheeses/local-security.json`（`0600` 权限）；
4. 环境密钥层（强制 `.gitignore`）：`.env`（Node 22 原生 `process.loadEnvFile()`，密钥仅 `${VAR}` 引用）。

### 3.2 文件级物理目录布局（单文件原则 ≤ 400 行，薄路由 ≤ 200 行）
```text
cheeses/
├── AGENTS.md                            # AI 施工宪章（优先级最高）
├── docs/
│   ├── ARCHITECTURE.md                  # 本文件（v1.0 / v1.1 / v1.2 单仓架构与技术栈总览）
│   ├── releases/v1.2.md                 # v1.2 范围、多 Agent 任务书与验收单（v0.1/v0.2/v1.0/v1.1 冻结只读）
│   ├── contracts/{01,06,07,12}.md       # 4 份单源活契约（唯一可写真身）
│   └── archive/                         # 历史归档（只读）
├── packages/shared/src/                 # Zod v4 共享契约（原生 z.toJSONSchema()，零 I/O）
├── apps/server/src/
│   ├── boot/                            # fail-closed 启动自检 + 主库白名单沙箱 + 原生 .env 加载
│   ├── core/                            # loader / block-patcher / validator(VAL-01~08) / command(5关) / sqlite-* / local-security / logger(pino) / normalize
│   ├── domains/
│   │   ├── documents/                   # chokidar 实时监听、排除目录、逻辑知识域解析、漂移核对
│   │   ├── discovery/                   # 【只读禁写】AST 双链
│   │   ├── ontology/                    # 概念/关系/知识域 CRUD、分组视角投影（3 口径 + jump）、按行消歧、归并/候选关系/Wiki 落盘编排
│   │   ├── search/                      # ⌘K 聚合搜索、FTS5 反向唤醒
│   │   ├── system/                      # 统一运行与审计流水、索引重建、PII 策略与白名单接口
│   │   ├── ai/                          # 【只读禁写】model-config / llm-client / pii-guard / prompt-fence / discovery-pipeline / wiki-drafter / index
│   │   └── mcp/                         # 【只读禁写】read-gate / answerability / tool-registry / transport / index
│   ├── routes/                          # 薄 Hono 路由 + middleware/auth.ts（LocalOwner / AIConsumer）
│   ├── app.ts / index.ts                # HTTP 服务主入口（含 POST /mcp）
│   └── mcp-stdio.ts                     # 本机 MCP stdio 独立只读入口
├── apps/web/src/
│   ├── styles/                          # 8 色概念高亮专用色板、极简布局基线与 Lucide 应用图标规格（1em / 描边 1.75）
│   ├── lib/                             # antd-theme.ts（原生 cssVar + WCAG AA 对比度校准 + 全局分隔线 token `colorBorderSecondary`）、api-client、status-display、unsaved-guard
│   ├── components/shell/                # 1:1 NavRail（含底部设置齿轮）、悬浮 ⌘K（ARIA）、四态错误边界（已退役顶栏同步图标）
│   └── features/                        # concepts（`v1.2` 分组视图：胶囊控制舱 / ConceptGroupCard / ConceptMiniCard 就地展开 / ConceptGroupModal / 紧凑行列表 / 状态灯，含共享 evidence-line.tsx）/ documents / graph / search / settings（SettingsLayout / ZonesPanel / CreateZoneModal / ZoneDetailPage / ZoneFormCards / ZoneDocTreePicker / PrivacyPanel / PiiItemsCard / PiiAllowlistCard / PiiItemFormModal / ModelsPanel / AiModelRow / AiDiscoveryPanel / AiPromptCard / McpPanel / McpScopeCard / McpToolsCard / McpTokenCard / McpCheckCard / LogsPanel；`v1.1` 起一卡一类，`ADR-064`）
└── tests/                               # e2e/（剧本 1–13 + MCP 双协议 E2E）+ eval/（6 类离线防假绿对抗夹具）
```

### 3.3 八条自动化守卫红线（`architecture-boundaries.test.ts` + `routes-audit.test.ts` + `knip` CI 强制拦截）
1. `core/*` 严禁反向导入 `domains/*`；
2. `domains/*` 严禁绕过 `core/command` 直接写真身磁盘；
3. **`domains/discovery`、`domains/ai`、`domains/mcp` 严禁导入 `core/command`**（物理锁定零真身写权）；
4. `apps/web` 严禁导入 `apps/server` 非 `type` 运行时代码；
5. 物理模块封装：`domains/<A>` 禁深导 `domains/<B>/*`、`features/<A>` 禁深导 `features/<B>/*`、`routes/*` 禁直引 `fs / better-sqlite3`；
6. 前端单源样式与死代码：禁 `.t-13/.t-16` 与 `bg-[var(--` / `text-[var(--`，`knip` 0 死依赖、0 死导出；
7. 前端排版防漂移（`ADR-043`）：禁 `.t-12/.t-14/.t-18` 及业务组件硬编码 `fontSize:` / `text-[...px]`（白名单仅 `GraphCanvas.tsx` SVG 与 `antd-theme.ts`）；
8. **MCP 白名单与鉴权防漏（`1.0` 新增）**：断言 `domains/mcp` 严格仅注册 7 个只读工具（0 写工具）；`routes-audit.test.ts` 断言所有写路由必过 Zod `.strict()` + `AuthContext === LocalOwner` + `Command`，`POST /mcp` 必挂 `Origin/Host` 与 Bearer 令牌中间件（`401` 不降级）。

---

## 四、`v1.0 / v1.1` 技术栈与红线（`05`）

- **后端**：`Node.js 22.21+ LTS`（原生 `fetch` + 原生 `process.loadEnvFile()`）+ `Hono` + **`zod` v4（原生 `z.toJSONSchema()`）** + `better-sqlite3` + `drizzle-orm` + `SQLite FTS5` + `chokidar` + `eemeli/yaml` + `write-file-atomic` + `unified / remark-parse` + `graphology / graphology-dag` + **`@modelcontextprotocol/sdk`** + **`pino`（`redact` 出口脱敏）** + 纯 TS 精简 PII 引擎（借 MIT `gitleaks` 密钥子集 + 中文规则 + 单次内存可逆映射）。
- **前端**：`React 19` + `Vite 6` + `Ant Design 6（antd；应用层图标用 `lucide-react`）` + 1:1 `auto-ontology` `NavRail` / `BackPanelLayout + DataTree` / 极简设置 4 项 + AntD 原生 `cssVar` / `useToken()` + `Tailwind CSS v4`（仅布局间距）+ `@tanstack/react-query`。
- **`v1.1` 视觉基线（`ADR-062 ~ ADR-064`）**：全局分隔线 token `colorBorderSecondary` 仅在 `antd-theme.ts` 定义；应用层图标唯一来源 `lucide-react`（`ADR-022` 有限例外，`@ant-design/icons` 直接依赖已移除），尺寸与描边由 `styles/theme.css` 单源规定；通用动词按钮纯图标化并带 `aria-label` + `Tooltip`；设置页一卡一类、多卡页面带短卡名。
- **`v1.2` 概念库分组视图（`ADR-068`）**：`group_by` 收窄 `domain / dir / file`（默认 `domain`，`flat` 退役），`groups[]` 必有并由服务端投影产出可选 `jump`（前端零查表）；前端胶囊控制舱 / 组卡 / 小卡就地展开 / 近全屏弹窗 / 紧凑行列表全部复用 AntD 6 原生组件与 token 单源，状态灯映射单源收口 `status-display.ts`；顶栏搜索入口 `Search` 纯图标按钮；SQLite DDL、MCP 7 工具与错误码零改动。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（含 8 条守卫、路由巡检、错误码查重与 6 类离线对抗夹具）+ `Playwright` + MCP 双协议 E2E + `pnpm verify` + `.github/workflows/ci.yml`。
- **永久禁止**：Postgres / pgvector / Redis / Neo4j / Docker 多容器 / 多厂商专有 AI SDK 堆叠 / LangChain 等重型 Agent 框架 / Python 跨语言服务 / `ts-rest` / `dotenv` / `cmdk` / 重型企业元模型（`node_types` & `screen_contracts`）。
