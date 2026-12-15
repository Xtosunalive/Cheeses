# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.6 原段取材与本机对读闭环`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握 `v3.6`（承 `v3.0–v3.5.2` 多人协作、确定性建库与单活切库底座）产品定位、双 SQLite + 轻写关联存储隔离、双端共用原段取材流水线、RBAC × TALOS 三档风险、原子化物理目录边界与自动化守卫红线。
> **单源纪律**：本文件**仅在轨道 A 架构版本换版时更新一次**；需求剧本、存储不变量、核心动作与视觉红线、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/`](./releases/) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：坚守“原始 Markdown 永久只读 + 人工确认的可信概念库 + 只读受控 MCP”核心路线，在 `v3.0–v3.5.2` 底座之上，`v3.6` 以最小新增依赖（仅增自带类型的轻量包 `diff-match-patch-es`，并基于既有 `unified/remark-parse` 新增方言解析）将**原段（Passage）升格为一等只读模型**，补齐零预整理即可独立运行的本机闭环——**双端共用 `PassageRetrievalService` 统一原段取材流水线、锚点聚合与 1 键自愿关联更正（`.cheeses/passage-links.json` + W3C `TextQuoteSelector` 重定位）、以及「数据源」问题文件闭环**。
- **多端分工（`v3.6` `NavRail` 升级 4+1 主入口：`搜索 → 数据源 → 概念库 → 图谱` + 底部 `设置`，默认落地页保持概念库不变）**：
  - **`搜索`（`v3.6` 升格第一主入口；`⌘K` 保持回车直开命中项并增「在搜索页查看全部」带入）**：`<Segmented>` 切换 `全部 | 原段 | 概念`；概念呈单层摘要卡 + 细竖线树状展开 + 右栏只读概念聚合预览（`ArrowUpRight` 跳概念库，不堆编辑表单）；原段支持精确编号无 `*` 防误混、中文双字覆盖率召回、同段（`same_passage`）/分散（`scattered`）显式标注、D4 实践优先排序、展开上下文、锚点后续聚合、1 键标更正/撤销（`<Popconfirm>`）与含 `library_id` 的稳定游标分页。
  - **`数据源`**：按 `member_source_dirs[]` 与作者隔离（直访他人 `404`，`Owner` 读记审计）、按路径自写抑制、按域剪枝目录树、划词 1 击暂存/速收模式、`ConceptHoverCard`、统一批量/单篇「AI 发现」与失败红点原地重试；**`v3.6` 新增按文件汇总的「问题文件」视图**（路径 / 原因 / 原段直达〔PII 点击时实时定位行号〕 / 现有域级对外状态：聚合收录失败、PII 标记与关联失配 `needs_review` 并提供过同源读门禁的人工重指认窗）。
  - **`概念库`（Glossary 工作区）**：左域树（含底部全库配置入口「概念类型 / 别名词典」`v3.5`）+ 右侧「概念｜关联资产」双 Tab + 概念详情 7 个实质 Tab + 表格汇总视图 + 「治理 ▾」下拉（去重候选 / 建图建议 / 清理清单）。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（严守图谱 0 未确认边）。
  - **`设置`**：`模型 → 隐私保护（含本机只读 org_directory PII 词源）→ 语义编译（纯配置）→ MCP（多命名令牌有效期/域交集；v3.7 补按库目录授权树与助手视角试查）→ 账号与组织 → 备份与恢复（v3.6 纳入 passage-links.json）→ 运行日志`。
  - **外部 AI 客户端（MCP）**：`v3.6` 保持 `stdio` / `POST /mcp` **7 个只读工具白名单零改动**（`Rule 8`）；`v3.7` 预留接入 `domains/passages` 扩至 **9 只读工具**（新增 `search_passages` 400–600 字软上限 + `get_passage_context`）及按库目录授权与主动排除联动（首次默认关闭，排除目录对外同步隐藏存档摘录与关联）。
- **明确不做**：`v3.7`（MCP 按库目录授权、排除联动、9 只读工具、助手视角试查，留作首期第二阶段 `M39–M40`）；远期（个人百科自动生长、整理规则引擎、跨案例自动诊断与成稿、非 Markdown 格式、ONNX/向量库硬依赖、`v4.0` 多库并发与统一身份、`v4.1` 移动端）；永久不做（AI/概率推测未经人审自动写真身、MCP 写回真身或改写原文、外置独立数据库、强制填表硬模板）。

---

## 二、双权威存储分区、TALOS 风险门与 6 道落盘关卡（`02 / 03`）

- **双权威物理隔离**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`）**：`ontology.yaml` 增可选 `concept_types[]`；`concepts/*.md` 增可选 `type?`（省略 = 未分类，旧库零迁移）；`decisions.yaml`（`DecisionEntrySchema.kind`）扩至 `concept | relation | dedupe | relation_suggestion`（缺省 `concept`）。
  2. **协作事务权威库（`.cheeses/collab.sqlite`，永不自动删除）**：`org_* / accounts / auth_sessions / change_proposals (含 withdrawn/expired) / concept_revisions / activity_events / hash_audit_entries / mcp_tokens / system_change_cursors`；`v3.0` 采纳写盘完整复用 `change_proposals / concept_revisions / activity_events / hash_audit_entries`。
  3. **纯派生与缓冲库（`.cheeses/index.sqlite`，`v3.6` 将 `"3.0.0"` 加入 `UPGRADABLE_SCHEMA_VERSIONS` 原地升版至 `schema_version = "3.6.0"` 保留运行态，遇损坏可自愈重建）**：FTS5、`sync_logs`、`pending_*`、`wiki_drafts`、`ai_audit_logs`、`discovery_jobs`、`discovery_chunk_cache`；**`v3.6` 新增 `passages`（不冗余存路径、展示回源 `documents`；仅存 `start_line / end_line` 与摘要，原段正文直切现有内存读模型，不建第二套 LRU、不常驻 AST）、`fts_passages`（标准 FTS5 存分词文本）与 `passage_links_index`（关联只读投影，按 `document_id + 锚点定位` 挂载）**；扫描按「缺段落行 / `content_hash` 变化」增量触发并同步清理已删/换身份文档孤立段落行（与双链共用语法树为可选优化）。
  4. **本机/单库运行态自愿关联层（`.cheeses/passage-links.json`，`v3.6` 新增，不进 Git 真身、轻写不进 TALOS）**：由 `core/passage-links-store.ts` 唯一原子落盘（所有 HTTP 写与后台重定位经 store 单写队列串行，先原子写 JSON → 更新 SQLite 投影 → 写 `hash_audit_entries` L1，任一步失败回滚 JSON 与投影；启动/切库失配自动重建投影；后台任务绑定启动时库实例，状态翻转亦记审计），撤销直删；可选纳入 `backup-fs.ts`（维持 `manifest_version: "2.0"`，恢复时有则整体替换、旧 2.0 备份无该文件则保留现有关联不动）；重定位仅跑变动文档关联，先限同 `document_id` 按 `^block-id` → W3C `TextQuoteSelector` → `diff-match-patch-es`（取 `exact` 头 32 字与尾 32 字在 `last_start_line ± 40` 行窗口分别匹配，`matchDistance` 取窗口字符长），多候选或失配标 `needs_review` 严禁跨篇改绑。
  5. **本机私有安全层（`.gitignore`）**：`.cheeses/local-security.json`（`0600`，存模型密钥、脱敏开关与 `org_directory_items` 本机只读词源缓存，零出域；人员权威仍在 `collab.sqlite` 的 `org_users`，`org-pii-bridge.ts` 只读查询消歧）+ `.env`。
- **统一原段取材流水线（`domains/passages/PassageRetrievalService`，双端共用）**：`Stage 0` 查前可见性门禁（`v3.6` 作者+黑名单 / `v3.7` +库级目录授权与排除）→ `Stage 1` 精确无 `*` 编号 + 中文双字覆盖率 FTS5 + 预留 `VectorRecallProvider` 空插槽 → `Stage 2` 词边界核验 + 同段/分散判定 + D4 实践优先校准 → `Stage 3` **关联按两端可读范围交集挂载（任一端不可读不挂载不漏摘录）** + 读模型按行切片/PII 遮蔽 + 含 `library_id` 的稳定游标分页（`v3.7` 注入 400–600 字软上限）。
- **TALOS 三档风险门**：`A`（本人单人范围无冲突直行 + 3-Way 合并）；`B`（改已确认定义/删概念关系/跨人或跨域去重与建图建议采纳 → 转 `ChangeProposal` 派单目标域 `Domain Steward`，复用 `R18` 与 `姓名（部门 · 角色）` 消歧）；`C`（`concept_types[]`、`alias_glossary[]`、策略/组织/令牌/备份等纯系统配置，**`Owner` 独占**，非 `Owner` 返 `403`）。原段关联为轻写通道，物理隔离于知识真身与 TALOS（`Rule 3`）。
- **6 道并发安全落盘关卡**：沙箱与 RBAC/风险预检 → `VAL-01`～`VAL-20` 硬拦截 → 查 `concept_revisions` 基线 CAS 与 3-Way 合并 → `1500ms` 按路径自写抑制 + `block-patcher` 双区原子写（含写意图文件）→ 双 SQLite 单事务同步 → 追加 SHA-256 `hash_audit_entries`（附 `corr=<id>`）。

---

## 三、原子化物理目录与 9+1 条自动化守卫（`04`）

```text
cheeses/
├── packages/shared/src/                 # Zod v4 共享契约（entities〔含 isCertifiedValidConcept 与可选 type?〕/ entities-governance / discovery-jobs / passages / api/*）
├── apps/server/src/
│   ├── boot/                            # 启动自检（遗留 running DiscoveryJob → interrupted 原子回收；library-switch-gate 单活切库并发门）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth-* / policy / risk-policy / action-factory / merge / validator*(VAL-01~20) / collab-sqlite-* / sqlite-* / command* / audit-chain / backup-fs / passage-parser / passage-links-store
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── passages/                    # 【v3.6 新，Rule 3 禁导 command】retrieval(双端共用) / anchor-relocator / links-service / issues-service / index
│   │   ├── assist/                      # 【v3.0 新，Rule 3 禁导 command】dedupe-detector / relation-suggester / cleanup-scanner / index
│   │   ├── ai/                          # 【Rule 3 禁导 command】原有 + discovery-job-runner / discovery-chunk-cache
│   │   ├── mcp/                         # 【Rule 3 禁导 command】read-gate（三路召回；v3.7 接 passages）+ tool-registry + token-registry
│   │   ├── governance/                  # TALOS / Steward 审批 / 去重与建图采纳编排（VAL-14 + concept_revisions + decisions.yaml）
│   │   └── {org,documents,ontology,backup,discovery,search,system}/
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9）：passages.ts + assist.ts + 原有路由
└── apps/web/src/features/               # 【Rule 5/6/7】search（v3.6 第一主入口原段/概念工作台） / sources（+ 批量 AI 发现与问题文件闭环） / glossary / governance / graph / settings
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件上限**：业务源码 ≤ 400 行、薄路由 ≤ 200 行。
- **`Rule 1–2`**：`core/` 禁反向导 `domains/*`；真身、备份与原段关联磁盘原语统一经 `core/command` / `core/backup-fs` / `core/passage-links-store`。
- **`Rule 3`（`v3.6` 扩列）**：`domains/{discovery,ai,mcp,org,assist,passages}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`domains/governance → domains/assist` 单向；`v3.6` `passages` 严禁反向导 `mcp / governance`；`v3.7` 预留 `domains/mcp → domains/passages` 只读单向边）。
- **`Rule 6–9`**：AntD 主题与 `UI-CHECKLIST.md` 守卫（`ui-hygiene`）；MCP 只读工具白名单（`Rule 8`：`v3.6` 锁死 7 只读工具，`v3.7` 扩至 9 只读工具仍 0 写工具）；全路由认证 + TALOS 风险档 + 轻写登记表（禁直引 `passage-links-store`、必写 `hash_audit_entries` L1，漏写即红，`Rule 9` 覆盖 `routes/passages.ts`）；文档体积与仓内路径校验（`docs-hygiene`）。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（`v3.6` 仅新增 1 个自带类型的轻量依赖 `diff-match-patch-es`，基于既有 `unified/remark-parse` 新增方言解析）**：`Node.js 22`（`>=22.0.0`，生产运行 `node apps/server/dist/index.js`）/ `Hono` / `zod v4` / `better-sqlite3` / `drizzle-orm` / `SQLite FTS5` / `chokidar` / `yaml` / `write-file-atomic` / `unified` + `remark-parse` / `diff-match-patch-es` / `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + 旧库 3.0.0 原地升版 + 空表首轮/改名新路径 + 对抗夹具）+ `Playwright`（`剧本 1–27` 确定性回归隔离双跑 + 5 主视图视觉基线〔M37 落地第 5 张〕）+ **库外独立实测**（按 `AC-R21-02` 实测关键词及原话找回、部分记忆改词和原文核对，完整问句作体验观察（`ADR-114`）；千篇热查 P95 ≤ 400ms、保存可查 P95 ≤ 2s、记录冷启动首次全量解析耗时）。
