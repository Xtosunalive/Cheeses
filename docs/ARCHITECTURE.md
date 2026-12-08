# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v2.2 MCP Agent-Ready 加固`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握 `v2.2`（承 `v2.0` 多人协作正式架构与 `v2.1` 运行态收口）产品定位、核心对象与双 SQLite 物理隔离、RBAC × 三档风险治理、原子化物理目录边界、9 条自动化守卫红线与技术选型（显式区分外部开源 / 模式参考 / 自研逻辑）。
> **单源纪律**：本文件**仅在大版本换版时更新一次**；高频易变的需求剧本、存储 DDL、接口动作、AntD 6 视觉细则与 ADR 台账一律以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本单 [`docs/releases/v2.2.md`](./releases/v2.2.md) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：多人共同维护同一个可信概念库的轻量服务化协作平台——延续纯文本知识真身（`ontology/*.yaml + concepts/*.md`）与零假边、零幻觉防线，在零外置重数据库（Postgres/Redis/Neo4j）前提下，以**账号与组织主数据一源四用**（RBAC 权限审计 / 作者与 `Domain Steward` 派单 / 自动灌入只读 PII 词源 / 部门+角色同名消歧）、**TALOS 三档风险 × 字段级 3-Way 自动合并 + 轻量提案审批**、**OpenMetadata Glossary 风格顶层换壳**、**SHA-256 防篡改哈希审计链**与**整包 `tar + sha256` 备份恢复**，升级为团队知识治理与多客户端 MCP 只读消费引擎。
- **多端分工**：
  - **多人 Web 工作台（OpenMetadata Glossary 风格，`数据源 → 概念库 → 图谱` + 底部设置）**：
    - 顶栏：面包屑 + 待办角标（「我的申请 ∪ 待我审批」变更申请计数，与概念库左树「待我处理」候选队列分离统计）+ 全局 `Search` 图标（`⌘K`）+ 主题切换 + 登录用户头像菜单；
    - **① `数据源`（原文档库界面升格，HTTP 沿用 `/api/documents/*`）**：按 `ontology.yaml#member_source_dirs[]` 与作者隔离（普通成员仅见本人材料目录树与文档，直访他人文档返 `404`；`Owner` 查看他人原文记脱敏读审计 `document.owner_read_private`）、收件箱总览、历史/公共无主文档认领（`PATCH /api/documents/:id/author`）、按行消歧 8 色高亮、划词 1 击暂存与速收模式、`ConceptHoverCard` 悬停/点击固定卡、单篇按需「AI 发现」；
    - **② `概念库`（Glossary 域概念一体工作区，融合原设置页知识域）**：左树列全部知识域（含全部 / 待我处理〔仅本人候选；`ADR-095` 起为候选专属视图：按「建议归入：<域名> / 未归域」分组、组头本组全选与批量确认〕；知识域列表末位「默认知识域」）→ 右侧域头（简介 + `Domain Steward` 指派）+ `概念`（胶囊控制舱聚焦降噪 + 组卡/小卡/弹窗 + 紧凑行 + 归并折叠）与 `关联资产`（仅本人材料域剪枝树）双 Tab；**概念详情升级 7 个实质 Tab**（`概览 / 术语 / 资产〔他人材料仅显标题与确认摘录、无路径不跳读〕/ 关系图谱 / 动态 / 自定义属性 / 数据观测`，零空壳）；
    - **③ `图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻量化玻璃浮卡（严守无假边律，0 渲染未确认边）；
    - **④ 底部「设置」（撤除「知识域」，按依赖/管理序排 7 子页）**：`模型 → 隐私保护（含组织自动派生只读 PII 词源）→ 语义编译 → MCP（多客户端域级令牌）→ 账号与组织 → 备份与恢复（整包导出与 check/run 原子恢复）→ 运行日志（含哈希链完整性校验）`。
  - **管理员同机 Obsidian**：服务端部署下，日常协作者统一通过 Web 与 MCP 接入；Obsidian 限管理员同机挂载维护自由正文与 Git 备份，`block-patcher` 持续保护 `## 要点` 与 `## 说明与思考`。
  - **外部 AI 客户端（MCP）**：经 `stdio` 或服务化 `POST /mcp`（多客户端独立命名 Bearer 令牌 + 绑定制约的知识域子集）仅调用 7 个只读工具（`Rule 8` 锁死 0 写工具；`ADR-094` 起 `get_source_excerpt` 一律读确认快照，并补齐服务级 `instructions` 与入参说明）。
- **明确不做（`3.0` 池与永久禁止）**：
  - `3.0` 池：OIDC 单点登录验收与启用（接口与代码保留、`v2.0` 默认关闭，`3.0` 启用与联调）、问答引用回写独立通道与两步核验飞轮、缺失词条缺口清单、申请/批准/下载他人原文、已核验问答库、独立 CLI 入口、浏览器直接上传原始 `.md`（`D1`）、飞书/钉钉/企微专有通讯录适配器（`D6`）、Apache Ossie 双向交换、Web 端聊天问答页、`Sigma.js v3` WebGL 图谱、`jsdiff` 双栏手动合并、`simple-git` 时间线 UI、外部只读源挂载、`retired + replaced_by` 合并流、1,000 篇独立压测、`node:sqlite` 迁移、375px 手机端适配与完整读屏改造；
  - 永久取消/禁止：人物软模板填表已取消；永久不做 Postgres / pgvector / Redis / Neo4j / Docker 多容器与重型 Agent 框架。

---

## 二、核心领域对象、双权威分区与 5 道服务化防线（`02 / 03`）

- **双权威存储分区（`collab.sqlite` 与 `index.sqlite` 均已推进至 `"2.1.0"`）**：
  1. **知识真身权威区（`ontology/*.yaml + concepts/*.md`）**：3 核心对象（`SourceDocument` 增 `author_user_id`、`Concept` 增 `created_by / updated_by`、`Relation` 增双端作者溯源）+ `Domain`（增 `steward_user_ids[]`，零安全开关）+ `access_policy`；
  2. **协作事务权威区（`.cheeses/collab.sqlite` 独立物理文件，10 张持久化表，永不自动删除）**：`org_departments`、`org_users`、`accounts`、`auth_sessions`、`change_proposals`、`activity_events`、`hash_audit_entries`、`mcp_tokens`、`system_change_cursors`、`concept_revisions`（单概念滚动保留 20 个 `Base` 快照支撑严格 3-Way 合并）；
  3. **派生索引与 AI 缓冲区（`.cheeses/index.sqlite`，随时可丢弃重建）**：`FTS5`、`sync_logs`、`ai_runs / pending_concepts (含 owner_user_id) / synonym_clusters / pending_relations / wiki_drafts / ai_audit_logs（含 `correlation_id`，`v2.1` 贯穿日志与审计的关联 ID）`；`v2.1` 起草稿与挂起提案按 TTL 生命周期回收（契约 `06 §5.6`）；
  4. **本机/服务端私有安全与密钥层（`.gitignore`）**：`.cheeses/local-security.json`（`0600`，含 `org_directory_items` 只读派生词源）+ `.env`（`CHEESES_SESSION_SECRET / OIDC / AI`）。
- **权限上下文 × 三档风险协同模型（`ADR-088 / ADR-091`）**：
  - **`AuthContext`**：`user`（`system_role: owner | contributor` + `steward_domain_ids[]`，兼容单人多域 Steward）与 `ai_consumer`（多命名令牌 + `scoped_domain_ids[]`）；显式环境变量 `CHEESES_AUTH_MODE=required|disabled_local_only`（非回环启动禁关认证）；
  - **3 档风险（自研 Hono 声明表 `core/risk-policy.ts`）**：`L1`（只读 + 作者自理本人文档新 `pending` + 补充 `evidence / aliases / tags` 无冲突走 **`core/merge.ts` 字段级 3-Way 自动合并**直落盘）｜`L2`（同字段碰撞/超 20 版本窗口返 `409` + 前端一键转提案，跨人同义归并/跨人语义候选关系路由对应 `Domain Steward`）｜`L3`（改正式概念定义、删概念/关系等正式内容写对 `Contributor` 转 `ChangeProposal` 返 `202`；`access_policy` / 域 / 设置 / 组织 / 备份 / 令牌等系统级配置一律仅 `Owner`，非 `Owner` 直返 `403`）。
  - **跨真身 + 双 SQLite 提交协议**：涉及真身文件的正式写均在 `CommandService.runExclusive` 串行队列按「① 落含 `intent_id + pre_file_sha256` 的 `.cheeses/write-intent.json` 意图 → ② 原子写真身 → ③ `collab.sqlite` 单事务写快照/活动/哈希链/游标 + 刷链头外部锚点并清意图 → ④ 同步 `index.sqlite` 派生投影」执行，启动检出残留意图且链内无 `intent_id` 且文件哈希已变时记 `recovery_gap`（纯 `collab.sqlite` 写直接走单事务不落意图文件）。
- **5 道服务化安全防线**：
  1. **身份网关门**：`AuthStack`（本地 `scrypt`+Session；OIDC 接口与代码保留、`v2.0` 默认关闭、不参与 `v2.0` 验收）三态裁决，坏凭据 `401` 严拒不降级，免登录模式强验回环且禁代理头；
  2. **角色与风险门**：全写路由必过 `core/action-factory.ts` + 自研 `core/risk-policy.ts` + `VAL-01~12`；
  3. **并发合并与提案门**：L1 3-Way 自动合并，冲突返 `409` + 一键转提案，正式内容 L3 对 `Contributor` 转 `ChangeProposal`（`202`）；
  4. **AI/PII 出域门**：`core/policy` 四元组裁决 + 组织主数据一源自动灌入带护栏 PII 脱敏 + 部门角色消歧；
  5. **哈希链与容灾门**：受控写路由（排除显式豁免表中的登录/登出与纯派生缓冲）追加 SHA-256 `hash_audit_entries`（触发器 + 外部链头锚点）+ `tar@^8` 知识内容集回滚（`ontology/ + concepts/ + collab.sqlite` 回滚，原始 `.md` 文档与空目录只补不删不覆盖，原地零拷贝保留 `.git / .obsidian / .gitignore / 未纳管附件 / 本地配置`）。

---

## 三、原子化物理目录约束与 9 条自动化守卫（`04`）

### 3.1 文件级原子布局（单业务文件 ≤ 400 行，薄路由 ≤ 200 行，仅经 `index.ts` 暴露门面）
```text
cheeses/
├── AGENTS.md / docs/ARCHITECTURE.md / docs/releases/v2.2.md / docs/contracts/{01,06,07,12}.md
├── packages/shared/src/                 # Zod v4 共享契约（auth-context / auth / org / governance / activity / backup / audit-chain / api/*）
├── apps/server/src/
│   ├── boot/                            # config.ts / sandbox.ts / local-mounts.ts / bootstrap-owner.ts
│   ├── core/                            # 【禁导 domains/*（Rule 1）】
│   │   ├── auth-{principal,password,session,oidc,stack}.ts
│   │   ├── {policy,policy-migration,risk-policy,action-factory,merge,audit-sanitizer,audit-chain,backup-fs}.ts
│   │   ├── {loader*,block-patcher,validator*,ignore-paths,local-security,logger,normalize}.ts
│   │   ├── collab-sqlite-{schema,ops}.ts + sqlite-{schema,ai-schema,rows,engine,fts,health,rebuild,search,store,ai-ops,proposal-ops}.ts
│   │   └── command.ts + command-{merge,concepts,pending,batch-pending,proposals,relations,sources,wiki}.ts
│   ├── domains/
│   │   ├── org/                         # 【只读禁导 command（Rule 3）】types / csv-json-adapter / scim-push-adapter / sync-service / pii-projection / disambiguation / index
│   │   ├── documents/                   # 【数据源】原有文件 + author-attribution / assets-tree
│   │   ├── ontology/                    # 【Glossary 后端】原有文件 + steward-service / observability-service
│   │   ├── governance/                  # 【变更提案与活动流，避开既有 AI 提案 domains/ontology/proposal-service】triage-queue / change-proposal-service / activity-service / index
│   │   ├── backup/                      # 【只读清单与编排，磁盘原语统一调 core/backup-fs（守 Rule 2）】manifest / exporter / restorer / index
│   │   ├── discovery/                   # 【只读禁写】AST 双链
│   │   ├── ai/                          # 【只读禁写】原有文件 + org-pii-bridge / cross-user-growth / llm-output-classify
│   │   ├── search/                      # ⌘K 检索 + FTS5 反向唤醒
│   │   ├── system/                      # 原有文件 + changes-cursor / audit-chain-service
│   │   └── mcp/                         # 【只读禁写】原有文件 + token-registry
│   └── routes/                          # 薄 Hono 路由（<=200行）+ middleware/auth.ts
├── apps/web/src/
│   ├── styles/ / lib/（antd-theme / api-client* / changes-poller / auth-context / unsaved-guard）
│   ├── components/shell/                # NavRail / AuthGate / UserMenu / GlobalSearchModal / SidePanel / DetailPrimitives / StatusBadge
│   └── features/                        # 【禁互相深导（Rule 5）】
│       ├── sources/                     # 原 documents 整链迁名并扩域剪枝目录树
│       ├── glossary/                    # 原 concepts + 原设置 Zones 融合：左域树 6 组件 + 组卡/胶囊 6 组件 + 概念详情 7 个实质 Tab 组件
│       ├── governance/                  # 我的申请 / 待我审批 / 申请抽屉 / 冲突 Diff / 跨人归并卡
│       ├── graph/                       # 轻量 SVG 无假边全图 + 浮卡
│       └── settings/                    # 模型 / 隐私保护 / 语义编译 / MCP / 账号与组织 / 备份与恢复 / 运行日志（已撤 Zones*）
└── tests/                               # 1:1 镜像 server/test/* & web/test/* + e2e/（剧本 1–21）+ eval/（8 类对抗夹具）
```

### 3.2 九条自动化守卫红线（`Rule 1–8` 延续 + `Rule 9` 新增 + 全仓 ≤400 行通用门禁）
1. **`Rule 1–8` 全部延续与加固**：全仓业务源码（`packages/shared/src` + `apps/server/src` + `apps/web/src`，测试目录豁免）由 `architecture-boundaries.test.ts` 强制拦截单文件 **≤ 400 行**（薄路由 **≤ 200 行**）；`Rule 3` 正则匹配全部 `core/command*.ts` 并扩至 `domains/org`；`routes-audit.test.ts` 禁导正则覆盖 `collab-sqlite-* / backup-fs / audit-chain / auth-*`；`Rule 5` 禁 `domains/<A>`/`features/<A>` 互相深导；`Rule 6/7` 守护 `antd-theme.ts` 单源与字体门禁；`Rule 8` 锁死 MCP 7 只读工具白名单。
2. **`Rule 9`（`M15` 落地：服务化认证、调用者审计链与风险门巡检）**：`routes-audit.test.ts` 遍历全部 Hono 路由，断言除公开登录/健康端点外全部挂载 `AuthStack`；全部写路由（除登录/登出）经 `Command` 透传 `actor_user_id` 写入 `hash_audit_entries`（`M17` 追加绑定 `risk_tier` 声明表校验）。

---

## 四、`v2.0–v2.2` 技术来源三分法（外部开源 / 模式参考 / 自研逻辑）与质量门禁（`05`）

- **外部成熟开源依赖**：
  - `tar@^8`（原生 TS/ESM、`strict: true` + `preservePaths: false` 防路径穿越，原生支持 POSIX 空目录）；（注：`openid-client` v6 休眠依赖已于 `v2.1.3` 移除，待 `v3.0 M22` OIDC 联调时再按实测引入。）
  - 延续既有 `Node.js 22.21+` / `Hono` / `zod v4` / `better-sqlite3` / `drizzle-orm` / `SQLite FTS5` / `chokidar` / `eemeli/yaml` / `write-file-atomic` / `remark-parse` / `graphology-dag` / `@modelcontextprotocol/sdk` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **模式参考（按 Hono + DI 轻量重写，严禁硬搬 Fastify 单例或免登录语义）**：
  - 认证栈模式（`core/auth-{principal,session,stack}.ts`）与 `changes-since` 整数游标轮询参考既有内部认证架构模式；`audit-sanitizer.ts` 参考脱敏正则模式；
  - OpenMetadata Glossary 交互范式 1:1 借鉴并 100% 复用 AntD 6 原生组件，延续 `v1.4` 移植的悬停与速收状态机。
- **自研领域逻辑（最小收敛，严守 Hono + DI）**：`core/risk-policy.ts` 与 `core/action-factory.ts`（按 `cheeses` 三档风险语义自研 Hono 声明表与执行器）、`core/merge.ts`（查 `concept_revisions` 真 `Base` 3-Way 合并）、`core/audit-chain.ts`、`core/backup-fs.ts`（守 `Rule 2`）、`domains/org/*`（`CSV/JSON` 导入 + 标准入站 `JSON/SCIM`）、`domains/backup/*`、`domains/governance/*` 与 `domains/ai/cross-user-growth.ts`；`v2.1` 新增 `core/correlation-context.ts`（Node 原生 `AsyncLocalStorage` 承载 `request_id / correlation_id`，零新增外部依赖）、扫盘重建窗口原子替换与草稿/挂起提案 TTL 生命周期回收。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9` + 8 类防假绿夹具 + 并发写压测 + 扫盘并发读回归 / TTL 清扫 / 零密钥零绝对路径扫描 / 审计端到端追溯）+ `Playwright`（`剧本 1–21` 隔离双跑）+ `pnpm verify`。
