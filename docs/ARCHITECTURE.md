# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.0 确定性建库、建图辅助与多路取用闭环`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握 `v3.0`（承 `v2.0–v2.3` 多人协作与工程稳健底座）产品定位、双 SQLite 物理隔离、RBAC × TALOS 三档风险、原子化物理目录边界与自动化守卫红线。
> **单源纪律**：本文件**仅在大版本换版时更新一次**；需求剧本、存储不变量、核心动作与视觉红线、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/`](./releases/) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**：坚守“人工确认的可信概念库 + MCP 只读受控消费”核心路线，在 `v2.x` 多人协作与工程稳健底座之上，以**零新运行时依赖**补齐 100% 确定性的四块可用性能力——**异步批量发现与块级缓存、FTS5 二级去重与共现‖图拓扑建图建议（写入前预览，图谱/MCP 永 0 未确认边）、可选概念类型与规则治理清理/表格汇总视图、MCP `search_concepts` 三路确定性召回**。
- **多端分工（`NavRail` 保持 0 新增顶层主入口：`数据源 → 概念库 → 图谱` + 底部 `设置`）**：
  - **`数据源`**：按 `member_source_dirs[]` 与作者隔离（直访他人 `404`，`Owner` 读记审计）、按路径自写抑制、按域剪枝目录树、划词 1 击暂存/速收模式、`ConceptHoverCard`；`v3.0`（`ADR-103`）统一作为「AI 发现」唯一工作现场——收件箱「待处理队列」右上提供批量「AI 发现」（运行中轻量化展示 `发现中 committed/total`），单篇失败于目录树呈 8px 红点、队列置顶、文档页头呈单行告警并均支持原地「重试发现」（复用块级缓存）。
  - **`概念库`（Glossary 工作区）**：左域树（全部 / 待我处理 / 各域 / 末位默认域）+ 右侧「概念｜关联资产」双 Tab + 概念详情 7 个实质 Tab；`v3.0` 在概念列表控制舱并列新增 **「表格汇总视图」**（AntD 原生只读 `Table`，投影类型/关系数/证据数/更新时间，7 Tab 不变），在右区顶栏嵌入 **概念类型管理抽屉（仅 `Owner`）**、**去重候选面板（`left_ref/right_ref` 区分 `concept|pending`，歧义禁批量合并）**、**建图建议面板（共现‖已确认边拓扑双路隔离 + 1 跳写入前预览）** 与 **治理清理清单面板（5 类规则，零关系 `size=1` 与孤立子图 `size≥2` 互斥）**；概念表单增可选 `type` 下拉与松散推荐属性提示。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（严守图谱 0 未确认边）。
  - **`设置`**：`模型 → 隐私保护（含本机只读 org_directory PII 词源）→ 语义编译（v3.0 回归纯配置：允许范围/策略开关/指令，移除编译状态卡）→ MCP（多命名令牌有效期/域交集）→ 账号与组织 → 备份与恢复 → 运行日志（承接 AI 发现详细排障记录）`。
  - **外部 AI 客户端（MCP）**：`stdio` 或 `POST /mcp` 严守 7 个只读工具白名单（`Rule 8`）；`v3.0` `search_concepts` 升级精确 > FTS5 > 域/邻接三路确定性召回（作废旧纯子串提示，同步更新 `tool-registry.ts`）。
- **明确不做**：`v3.1`（Vibe Monitor 结构压力预警与 400 行红线软化）；`v4.0`（MCP 问答引用回写飞轮、两步核验、真实消费缺口清单、已核验问答库、OIDC 联调、他人原文借阅）；永久不做（AI/概率推测未经人审自动写真身、外置图库/向量库/队列中间件、强制填表硬模板）。

---

## 二、双权威存储分区、TALOS 风险门与 6 道落盘关卡（`02 / 03`）

- **双权威物理隔离**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`）**：`ontology.yaml` 增可选 `concept_types[]`；`concepts/*.md` 增可选 `type?`（省略 = 未分类，旧库零迁移）；`decisions.yaml`（`DecisionEntrySchema.kind`）扩至 `concept | relation | dedupe | relation_suggestion`（缺省 `concept`）。
  2. **协作事务权威库（`.cheeses/collab.sqlite`，永不自动删除）**：`org_* / accounts / auth_sessions / change_proposals (含 withdrawn/expired) / concept_revisions / activity_events / hash_audit_entries / mcp_tokens / system_change_cursors`；`v3.0` 采纳写盘完整复用 `change_proposals / concept_revisions / activity_events / hash_audit_entries`。
  3. **纯派生与缓冲库（`.cheeses/index.sqlite`，随时可重建）**：FTS5、`sync_logs`、`pending_*`、`wiki_drafts`、`ai_audit_logs`；`v3.0` 新增 `discovery_jobs`（`running / completed / failed / interrupted`）与 `discovery_chunk_cache`（键 `doc_hash + chunk_index + model_id + prompt_ver`，`prompt_ver` 自动取 SHA-256 前 12 位）；概念投影补 `relation_count / evidence_count / updated_at`（优先 `concept_revisions/activity_events`，回落文件 `mtime`）。
  4. **本机私有安全层（`.gitignore`）**：`.cheeses/local-security.json`（`0600`，存模型密钥、脱敏开关与 `org_directory_items` 本机只读词源缓存，零出域；人员权威仍在 `collab.sqlite` 的 `org_users`，`org-pii-bridge.ts` 只读查询消歧）+ `.env`。
- **TALOS 三档风险门**：`A`（本人单人范围无冲突直行 + 3-Way 合并）；`B`（改已确认定义/删概念关系/跨人或跨域去重与建图建议采纳 → 转 `ChangeProposal` 派单目标域 `Domain Steward`，复用 `R18` 与 `姓名（部门 · 角色）` 消歧）；`C`（`concept_types[]`、策略/组织/令牌/备份等纯系统配置，**`Owner` 独占**，非 `Owner` 返 `403`）。
- **6 道并发安全落盘关卡**：沙箱与 RBAC/风险预检 → `VAL-01`～`VAL-16` 硬拦截 → 查 `concept_revisions` 基线 CAS 与 3-Way 合并 → `1500ms` 按路径自写抑制 + `block-patcher` 双区原子写（含写意图文件）→ 双 SQLite 单事务同步 → 追加 SHA-256 `hash_audit_entries`（附 `corr=<id>`）。

---

## 三、原子化物理目录与 9+1 条自动化守卫（`04`）

```text
cheeses/
├── packages/shared/src/                 # Zod v4 共享契约（entities〔含 isCertifiedValidConcept 与可选 type?〕/ entities-governance / discovery-jobs / api/*）
├── apps/server/src/
│   ├── boot/                            # 启动自检（含遗留 running DiscoveryJob → interrupted 原子回收）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth-* / policy / risk-policy / action-factory / merge / validator*(VAL-01~16) / collab-sqlite-* / sqlite-* / command* / audit-chain / backup-fs / correlation-context
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── assist/                      # 【v3.0 新，Rule 3 禁导 command】dedupe-detector / relation-suggester / cleanup-scanner / index
│   │   ├── ai/                          # 【Rule 3 禁导 command】原有 + discovery-job-runner / discovery-chunk-cache
│   │   ├── mcp/                         # 【Rule 3 禁导 command】read-gate（三路召回）+ tool-registry（同步更新说明）+ token-registry
│   │   ├── governance/                  # TALOS / Steward 审批 / 去重与建图采纳编排（VAL-14 + concept_revisions + decisions.yaml）
│   │   └── {org,documents,ontology,backup,discovery,search,system}/
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9）：assist.ts + 原有路由
└── apps/web/src/features/               # 【Rule 5/6/7】sources（+ 统一批量 AI 发现与文件级失败感知） / glossary（+ Table / Types / Dedupe / RelationSuggestions / Cleanup） / governance / graph / settings（纯配置）
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件上限**：业务源码 ≤ 400 行、薄路由 ≤ 200 行。
- **`Rule 1–2`**：`core/` 禁反向导 `domains/*`；真身与备份磁盘原语统一经 `core/command` / `core/backup-fs`。
- **`Rule 3`（`v3.0` 扩列）**：`domains/{discovery,ai,mcp,org,assist}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`v2.3` 已落地；`v3.0` 明确单向 **`domains/governance → domains/assist`**，`assist` 严禁反向导 `governance`）。
- **`Rule 6–9`**：AntD 主题与 `UI-CHECKLIST.md` 守卫（`ui-hygiene`）；MCP 7 只读工具白名单（`Rule 8`）；全路由认证 + TALOS 风险档 + 哈希审计链巡检（`Rule 9`）；文档体积与仓内路径校验（`docs-hygiene`）。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（`v3.0` 零新增外部运行时依赖）**：`Node.js 22`（`>=22.0.0`，生产运行 `node apps/server/dist/index.js`）/ `Hono` / `zod v4` / `better-sqlite3` / `drizzle-orm` / `SQLite FTS5` / `chokidar` / `yaml` / `write-file-atomic` / `remark-parse` / `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + 对抗夹具）+ `Playwright`（`剧本 1–25` 隔离双跑 + 视觉基线）+ `AC-R10-13` 真库第二步概念级 10 题独立实测（≥ 8/10）。
