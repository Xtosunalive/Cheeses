# ARCHITECTURE.md — cheeses 单仓架构与技术栈总览（`v3.6 本机知识检索、自然引用与跨文档复用，D22 架构及存储修订已确认`）

> **定位与更新节奏**：本文件让**只打开 `cheeses` 单仓的新 AI 会话（如多 Agent 子代理）**无需读取外部控台仓 `D`，即可完整掌握 `v3.6`（承 `v3.0–v3.5.2` 多人协作、确定性建库与单活切库底座）产品定位、双 SQLite 与只读派生引用、双端共用原段取材流水线、RBAC × TALOS 三档风险、原子化物理目录边界与自动化守卫红线。
> **单源纪律**：本文件**仅在轨道 A 架构版本换版时更新一次**；需求剧本、存储不变量、核心动作与视觉红线、ADR 台账以 [`docs/contracts/`](./contracts/) 4 份活契约与当期版本切片 [`docs/releases/`](./releases/) 为唯一真身。

---

## 一、产品定位、多端分工与演进边界（`00 / 01`）

- **定位**。原始 Markdown 由用户维护，正式概念与关系仍经确认，MCP 只读。按 ADR-115，v3.6 以已有文档和原段检索、自然引用、相关记录及问题文件支撑本机复用。本文描述目标架构。[施工切片](releases/v3.6.md) 已按 D22 更新，PR #143 的基线实现仍待调整。
- **多端分工（`v3.6` `NavRail` 升级 4+1 主入口：`搜索 → 数据源 → 概念库 → 图谱` + 底部 `设置`，默认落地页保持概念库不变）**：
  - **`搜索`（`v3.6` 升格第一主入口；`⌘K` 保持回车直开命中项并增「在搜索页查看全部」带入）**：`<Segmented>` 切换 `全部 | 文档 | 原段 | 概念`；概念呈单层摘要卡 + 细竖线树状展开 + 右栏只读概念聚合预览（`ArrowUpRight` 跳概念库，不堆编辑表单）；原段支持精确编号无 `*` 防误混、中文双字覆盖率召回、同段（`same_passage`）/分散（`scattered`）显式标注、D4 实践优先排序、展开上下文、显示相关记录的共同线索、按文档身份回源与含 `library_id` 的稳定游标分页。
  - **`数据源`**：按 `member_source_dirs[]` 与作者隔离（直访他人 `404`，`Owner` 读记审计）、按路径自写抑制、按域剪枝目录树、划词 1 击暂存/速收模式、`ConceptHoverCard`、统一批量/单篇「AI 发现」与失败红点原地重试；**`v3.6` 新增按文件汇总的「问题文件」视图**（路径 / 原因 / 原段直达〔PII 点击时实时定位行号〕 / 现有域级对外状态：聚合收录失败和 PII 标记。文档检查器保留属性与本文概念，并增加本文引用和反向引用。点击正文文件链接优先打开文档）。
  - **`概念库`（Glossary 工作区）**：左域树（含底部全库配置入口「概念类型 / 别名词典」`v3.5`）+ 右侧「概念｜关联资产」双 Tab + 概念详情 7 个实质 Tab + 表格汇总视图 + 「治理 ▾」下拉（去重候选 / 建图建议 / 清理清单）。
  - **`图谱`**：全库只读 SVG 图谱总览 + 1 跳高亮 + 轻浮卡（严守图谱 0 未确认边）。
  - **`设置`**：`模型 → 隐私保护（含本机只读 org_directory PII 词源）→ 语义编译（纯配置）→ MCP（多命名令牌有效期/域交集；后续版本（ADR-117）补按库目录授权树与助手视角试查）→ 账号与组织 → 备份与恢复→ 运行日志`。
  - **外部 AI 客户端（MCP）**：`v3.6` 保持 `stdio` / `POST /mcp` **7 个只读工具白名单零改动**（`Rule 8`）；后续版本（ADR-117）预留接入 `domains/passages` 扩至 **9 只读工具**（新增 `search_passages` 400–600 字软上限 + `get_passage_context`）及按库目录授权与主动排除联动（首次默认关闭，排除目录对外同步隐藏存档摘录与关联）。
- **明确不做**：后续版本（ADR-117，MCP 按库目录授权、排除联动、9 只读工具、助手视角试查，原首期第二阶段 `M39–M40`）；远期（个人百科自动生长、整理规则引擎、跨案例自动诊断与成稿、非 Markdown 格式、ONNX/向量库硬依赖、`v4.0` 多库并发与统一身份、`v4.1` 移动端）；永久不做（AI/概率推测未经人审自动写真身、MCP 写回真身或改写原文、外置独立数据库、强制填表硬模板）。

---

## 二、双权威存储分区、TALOS 风险门与 6 道落盘关卡（`02 / 03`）

- **双权威物理隔离**：
  1. **知识真身（`ontology/*.yaml + concepts/*.md`）**：`ontology.yaml` 增可选 `concept_types[]`；`concepts/*.md` 增可选 `type?`（省略 = 未分类，旧库零迁移）；`decisions.yaml`（`DecisionEntrySchema.kind`）扩至 `concept | relation | dedupe | relation_suggestion`（缺省 `concept`）。
  2. **协作事务权威库（`.cheeses/collab.sqlite`，永不自动删除）**：`org_* / accounts / auth_sessions / change_proposals (含 withdrawn/expired) / concept_revisions / activity_events / hash_audit_entries / mcp_tokens / system_change_cursors`；`v3.0` 采纳写盘完整复用 `change_proposals / concept_revisions / activity_events / hash_audit_entries`；`v3.7` 前向迁移至 `2.3.0` 新增历史证据八表（`source_versions / evidence_records / evidence_groups / evidence_group_members / evidence_events / evidence_watermarks / source_sequence_counters / evidence_history_starts`，ADR-118–120）：每库观察序号与源版本、只存片段的证据记录、候选证据组与事件候选（程序校验，不进正式区）、独立水位与历史起点，随整库快照进备份；历史写入由扫描回调自动执行，不经正式写队列、不写正式真身，审计归属 `collab.sqlite`；`index.sqlite` 不承载历史，重建不碰。
  3. **派生索引与缓冲库**。`.cheeses/index.sqlite` 保留既有检索、发现任务与运行缓冲职责。文档正文从已有读模型按原始行读取，原段与全文索引按内容变化增量更新。双链与本地 Markdown 链接依原文重建，正反向读取同一份结果。
  4. **文档引用的来源**。按 ADR-116，活动库内的正反向读取共享每处链接记录，按目标建立反查索引。服务重启从当前笔记重建，切库释放。保持常规备份恢复，不新增持久关系表或历史数据处理。
  5. **本机私有安全层（`.gitignore`）**：`.cheeses/local-security.json`（`0600`，存模型密钥、脱敏开关与 `org_directory_items` 本机只读词源缓存，零出域；人员权威仍在 `collab.sqlite` 的 `org_users`，`org-pii-bridge.ts` 只读查询消歧）+ `.env`。
### 读取与变更

- **统一原段取材流水线（`domains/passages/PassageRetrievalService`，双端共用）**：`Stage 0` 查前可见性门禁（`v3.6` 作者+黑名单 / 后续版本 +库级目录授权与排除，ADR-117）→ `Stage 1` 精确无 `*` 编号 + 中文双字覆盖率 FTS5 + 预留 `VectorRecallProvider` 空插槽 → `Stage 2` 词边界核验 + 同段/分散判定 + D4 实践优先校准 → `Stage 3` 可核对的相关线索 + 读模型按行切片/PII 遮蔽 + 含 `library_id` 的稳定游标分页（后续版本注入 400–600 字软上限）。
- **历史证据采集链（`v3.7` W2，ADR-118/119）**：`documents/service.ts` 扫描完成回调列表（`document-links` 引用刷新在前、`evidence-capture` 采集在后、`evidence-organize` 自动整理排队在末，派生刷新与 `index.sqlite` 重建零采集；单个回调失败只记固定描述 + 安全错误码的脱敏 `sync_logs`，原始异常消息零外泄；组合根关库置 `markRuntimeClosed` 并注入延迟日志通道——挂起同步/回调在切库后释放时，晚到同步被拒且错误流水（`EVIDENCE_RUNTIME_CLOSED`）仍写**原库** sync_logs（当前同库用当前新 store，否则 `core/closed-library-sync-log.ts` 对原库现有 index.sqlite `fileMustExist` 极小写入，复用 `appendSyncLogOp`；一次挂起同步去重单条，绝不写另一库、不重开采集、不建文件）。写入层 `core/collab-evidence-ops.ts`（清理级联拆 `core/collab-evidence-sanitize.ts`；候选组/成员/水位写入层拆 `core/collab-evidence-group-ops.ts`）的历史写入器由 `boot/library-runtime.ts` 装配时一次性绑定目标库 ID 与该库 `collab.sqlite` 句柄（`boot/swappable-services.ts` 承接热替换 Proxy），不读全局活动库；幂等只比同库同身份最新观察哈希，序号与观察、片段同事务提交，新增/更新观察经 `loadCurrentSource` 实时核验全文哈希与 `assertUnchanged`（扫描→采集竞态零缓存旧版本）；初始批边界在每次采集遍历前按库一次性取定并持久化 `evidence_history_starts`（首采尝试即登记 `initial_batch`，旧包起点沿用其时间，恢复新包按最早观察兜底）；排除清理经 SQL 子查询按 `document_id` 定位（无 IN 参数拼接），覆盖全部片段行（含仅定位）、组主题/目标/理由/指纹、同组全部事件与受影响组各 `output_ver` 水位，未挂载/缺失不与主动排除混淆；恢复起点按已验证备份清单 `collab_schema_version` 判定（< 2.3.0 才记一行，空 2.3.0 不误记）。W2 全部合法原段只存定位与哈希；本机「对照原文」读入口 `services.evidenceReadBack.readBack` 由 `boot/library-read-services.ts` 运行态装配（无新增 HTTP，复用 `ai.piiGuard.maskForDisplay`），仅限本机登录用户，核验 (库, 文档, 序号) 为该文档最新观察、(文档, 序号, 起止行, 范围哈希, 内容哈希) 六元组在 `evidence_records` 落库存在、当前可见性（排除/挂载/作者）与实时全文 + 范围哈希，匿名与 AI 身份一律拒绝。
- **候选证据组与自动整理（`v3.7` W3，ADR-120/122）**：召回/模型适配/成员校验/编排拆 `domains/documents/evidence-recall|evidence-group-llm|evidence-group-validate|evidence-analyze|evidence-job-runner|evidence-scope-check|evidence-recall-compose|evidence-prompt-budget`，组合薄层 `boot/evidence-organize-wiring.ts`。每起点一份独立输入一次送模（≤9 段、跨篇 ≤6、每作业 ≤20 份同显式项目、至少两条不同合格定位才自动送模、跨篇检索只用起点短句且至少 1 条其它文档匹配否则不发送）；**容量硬门禁** `evidence-prompt-budget.ts`（发送消息总字符 ≤6000 含围栏与输出预留，超量整段减末位候选、起点超长报「原段过长，未分析」绝不截断原文，哈希与水位只按实际发送集合、同集合同版本重排幂等，手动补跑只补未完成输入）；模型走负责人实测紧凑 wire 协议（单一围栏 `E<n> L<起>|<内容>` 行、exclude→members→四字段、覆盖性核验全输入、`{}` 非法、显式 `{"groups":[]}` 记无匹配）；程序严校映射共享 Schema，伪造/错摘/越权/项目冲突/错误目标/不足两成员/corrected 自指逐项留机器原因，任何拒绝整份退回（零组零水位）；组、成员、完成水位同一事务。持续许可存 `local-security.json` 可选字段（`core/local-security-evidence.ts`，0600 原子更新，缺失默认关），绑定库运行态代次/本人/去向端点+模型摘要/许可代次/范围快照，切库（切换时即前移目标库代次，早于任何切入扫描）、换模型（含 A→B→A）、云端白名单任何变动（扩大或收缩）、撤权重开、账号停用均持久作废（关闭即便无持续许可也写墓碑变化状态），范围外候选仅跳过该文档且范围核对先于原文回读；作业执行器与概念发现共享单飞（**双向互斥对齐 fix7**：证据探针同时并入批量共享探针与同步单篇共享探针——证据作业运行中批量与同步 runDiscovery 均被拒，证据侧经组合根回填的探针核对批量与同步占用）；任务绑定排队授权代次与失效计数（撤销/启用/模型/白名单/**PII 策略持久变化含组织目录投影**在 persistFile 保存点推进计数），发送前（含每次重试）/落库前逐成员重查实时源哈希与观察序号、许可与实时白名单、**可见性与黑名单**、PII，任一失败零发送零落库且被拦截批 ai_runs 记 failed 绝不记 completed；未配模型停止作业泵；执行异常逐输入隔离收敛终态，启动清扫标中断；**整篇文档级 skip_document 门** `evidence-pii-gate.ts`（以最新完整文件原文调真实 `guardIgnoringLoopback`、失败关闭，命中文档任何段——含非召回段——不得出站/入组/入水位，判定缓存键含失效计数，发送/落库前逐成员重查真实全文）；**单次明确补跑**为一次性内存授权（真实 Owner + 显式去向与范围：本机前缀非空、云端以当前白名单为上限且子集不得扩大；不落盘、不建持久许可，consentStamp+模型摘要+白名单快照捕获创建时状态，撤销/重开/代次/模型/白名单任何变化后旧批丢弃，授权主体降级同样丢弃；发送前与落库前都核对；召回/发送/落库用同一份授权范围逐成员核对）；复用 ai_runs（doc_hashes 透传基线，旧概念水位零影响）；模型自由文本不落库不入日志（持久化用固定安全占位），事件类型仅提案、生效事件零写入（W4 未授权）。fix5：输出版本摘要按 evidence ID 排序的逐成员实际脱敏文本独立计算（重排幂等，消息拼装不变）+ PII 策略哈希（脱敏配置变化即重算）；组级**先验后去重**——校验后与库内既有组按成员快照集合精确判同，换模型复算/跨响应重复被既有组吸收不重复建组，完成水位仍按本集合输出版本独立记录；wire 映射提案逐一过共享 `EvidenceGroupProposalSchema` 运行时严校（任一不合整份作废重试）；拒绝非空归类 failed 重试而非误判 no_match 跳过成功；作业执行逐输入隔离异常（单份端点错误不吞同批其余输入，错误用固定安全文案，`llm-client` 可选私密开关使错误消息不含端点回显文本、debug 不记响应全文）。

### v3.6 文档检索与引用读取

1. **扫描与识别**。复用 `domains/documents/scanner.ts` 已有的可收录与排除路径清单。排除路径只在服务端阻止短名误绑，不参与内容解析、检索和候选展示。目录读取失败时不能将不完整清单当成唯一性证明。
2. **解析与更新**。`domains/discovery` 共用 Markdown 语法树，保留双链及本地相对链接的位置，跳过代码与外链。`domains/documents` 根据原路径、唯一短名和章节或块解析文件。名称或路径变更同时刷新未改动来源的受影响链接。无可靠目标时不跳转，位置失效仍可打开已确认文件。
3. **访问与分页**。按当前库和读者验证来源与目标的挂载、排除和作者权限，按来源分组前过滤。保留每一处，统计后分页。相同词面不代表共同引用。共同目标及两篇来源均须可读。切库丢弃旧响应，查询、权限或索引变化后旧游标失效。
4. **入口**。快捷搜索按上限直达，工作台可续读完整结果。以文档身份回源，不用分词路径跳转。正文链接打开文件，正式概念从本文概念进入。正文跳转与反查使用同一批数据。

### 存储与更新的目标模块

路径以 `apps/server/src` 为根。下表对应 M35–M37 施工单。基线已具备原段检索、导航和问题文件，以下是 D22 的改动目标。实验范围见 [引用索引验证](reviews/v3.6-引用索引验证.md)。具体类型与字段仍归共享契约及源码维护。

| 阶段 | 目标模块及职责 |
| --- | --- |
| M35 查询回源 | `core/sqlite-engine.ts` 已有 400 行，先拆出 `core/sqlite-document-search.ts` 读取下一批候选。`core/document-search-hits.ts` 按文档身份回源，`domains/search/document-page.ts` 校验可见性再组页。不复制文档正文或以分词串定位。 |
| M36 来源提取 | `domains/discovery/document-link-extract.ts` 与现有 `wikilink-ast-extract.ts` 复用解析位置。保留同一行不同偏移，区分双链与本地相对路径。既有发现流程自行维护正式概念候选。 |
| M36 判定与建索引 | `domains/documents/document-link-target.ts` 纯函数判断路径、唯一性与可选位置。`document-link-index.ts` 按来源和目标组织同一组记录。`document-link-refresh.ts` 比较来源版本及受影响的目标，准备新批次并原子替换。 |
| M36 装配与生命周期 | 从 `boot/library-runtime.ts` 抽出 `boot/library-read-services.ts` 装配和释放活动库服务。先按 03 拆出 `domains/documents/scan-moves.ts` 再接入扫描完成事件。不要在 `core/sqlite-store.ts` 的单文档写入循环中重复建全库索引。 |
| M36 权限与反查 | `core/document-visibility.ts` 共用读取规则。`domains/documents/document-references.ts` 复核两端文档及版本，`reference-page.ts` 按文件分组、计数、稳定续读。共同线索由 `domains/passages/related-records.ts` 读取可见结果。 |
| M36 退出旧路径 | 在 `core/sqlite-passage-schema.ts`、`core/sqlite-passage-ops.ts`、`core/backup-fs.ts` 和 `core/backup-restore-fs.ts` 移除手工关系专用分支，保留原段与普通备份职责。不对既有测试库执行批量清理。 |
| M37 使用 | `features/search/useSearchWorkbench.ts` 与 `features/sources/DocumentReferencesSection.tsx`（基于 `apps/web/src`）只消费当前读者可见的一页，切库和重查丢弃旧结果，不自行推算全库引用数。 |

### 调用方向与退出检查

- 保留 `unified` 和 `remark-parse` 的原文位置。由启动层组合发现、文档和取材接口。传给取材模块的是可读的共同线索，禁止跨域深导、向上回调形成依赖环或将推断写入正式知识。
- M35 保持现有原段流式候选与全量去重。工作台文档和概念独立分页，不能直接循环快捷列表。M36 同时撤下手工关系对排序、游标、轻写、备份、投影健康检查和前端的影响，保留读者与权限版本校验。专用 `diff-match-patch-es` 仅随重定位器最后一个调用退出，不引入替代库。

### 正式知识的写入保护

- **TALOS 三档风险门**：`A`（本人单人范围无冲突直行 + 3-Way 合并）；`B`（改已确认定义/删概念关系/跨人或跨域去重与建图建议采纳 → 转 `ChangeProposal` 派单目标域 `Domain Steward`，复用 `R18` 与 `姓名（部门 · 角色）` 消歧）；`C`（`concept_types[]`、`alias_glossary[]`、策略/组织/令牌/备份等纯系统配置，**`Owner` 独占**，非 `Owner` 返 `403`）。文档引用只读，随原文重建，不向正式关系或 TALOS 提交写入。
- **6 道并发安全落盘关卡**：沙箱与 RBAC/风险预检 → 适用的写入校验 → 查 `concept_revisions` 基线 CAS 与 3-Way 合并 → `1500ms` 按路径自写抑制 + `block-patcher` 双区原子写（含写意图文件）→ 双 SQLite 单事务同步 → 追加 SHA-256 `hash_audit_entries`（附 `corr=<id>`）。

---

## 三、原子化物理目录与 9+1 条自动化守卫（`04`）

```text
cheeses/
├── packages/shared/src/                 # Zod v4 共享契约（entities〔含 isCertifiedValidConcept 与可选 type?〕/ entities-governance / evidence〔v3.7 历史证据七 Schema〕/ discovery-jobs / passages / api/*）
├── apps/server/src/
│   ├── boot/                            # 启动自检（遗留 running DiscoveryJob → interrupted 原子回收；library-switch-gate 单活切库并发门）
│   ├── core/                            # 【Rule 1 禁导 domains/*】auth-* / policy / risk-policy / action-factory / merge / validator* / collab-sqlite-*（含 v3.7 collab-evidence-schema 历史证据 DDL）/ sqlite-* / command* / audit-chain / backup-fs / passage-parser
│   ├── domains/                         # 【Rule 5 门面隔离 + Rule 5c 域间无环】
│   │   ├── passages/                    # 检索、共同线索和问题文件，禁止调用写命令
│   │   ├── assist/                      # 【v3.0 新，Rule 3 禁导 command】dedupe-detector / relation-suggester / cleanup-scanner / index
│   │   ├── ai/                          # 【Rule 3 禁导 command】原有 + discovery-job-runner / discovery-chunk-cache
│   │   ├── mcp/                         # 【Rule 3 禁导 command】read-gate（三路召回；后续版本接 passages，ADR-117）+ tool-registry + token-registry
│   │   ├── governance/                  # TALOS / Steward 审批 / 去重与建图采纳编排（VAL-14 + concept_revisions + decisions.yaml）
│   │   └── {org,documents,ontology,backup,discovery,search,system}/
│   └── routes/                          # 薄 Hono 路由（≤200 行，全过 Rule 9）：passages.ts + assist.ts + 原有路由
└── apps/web/src/features/               # 【Rule 5/6/7】search（v3.6 第一主入口文档/原段/概念工作台） / sources（+ 批量 AI 发现与问题文件闭环） / glossary / governance / graph / settings
```

### 自动化守卫红线（`pnpm verify` 机器拦截）
- **单文件上限**：业务源码 ≤ 400 行、薄路由 ≤ 200 行。
- **`Rule 1–2`**：`core/` 禁反向导 `domains/*`；真身与备份磁盘操作仍经 `core/command` / `core/backup-fs`。
- **`Rule 3`（`v3.6` 扩列）**：`domains/{discovery,ai,mcp,org,assist,passages}` 物理禁导 `core/command*.ts`。
- **`Rule 5 / 5c`**：跨切片仅经 `index.ts`；`domains/*` 有向依赖图严格无环（`domains/governance → domains/assist` 单向；`v3.6` `passages` 严禁反向导 `mcp / governance`；后续版本（ADR-117）预留 `domains/mcp → domains/passages` 只读单向边）。
- **`Rule 6–9`**：AntD 主题与 `UI-CHECKLIST.md` 守卫（`ui-hygiene`）；MCP 只读工具白名单（`Rule 8`：`v3.6` 锁死 7 只读工具，后续版本（ADR-117）扩至 9 只读工具仍 0 写工具）；全路由认证 + TALOS 风险档，保留正式写操作审计。检索及引用只读。文档体积与路径继续由 `docs-hygiene` 校验。

---

## 四、技术栈与质量门禁（`05`）

- **运行时与依赖（`v3.6` 复用既有 Markdown 解析器）**：`Node.js 22`（`>=22.0.0`，生产运行 `node apps/server/dist/index.js`）/ `Hono` / `zod v4` / `better-sqlite3` / `drizzle-orm` / `SQLite FTS5` / `chokidar` / `yaml` / `write-file-atomic` / `unified` + `remark-parse` / `graphology-dag` / `@modelcontextprotocol/sdk` / `tar@^8` / `pino` / `React 19` / `Ant Design 6` / `lucide-react` / `motion` / `Tailwind CSS v4`。
- **质量门禁**：`Biome` + `tsc` + `knip` + `Vitest`（`Rule 1–9 / 5c` + `docs-hygiene` + `ui-hygiene` + 空表首轮/改名新路径 + 对抗夹具）+ `Playwright`（`剧本 1–27` 确定性回归隔离双跑 + 5 主视图视觉基线〔现有 macOS 浅色快照，深色覆盖须单独列证，见 UI-CHECKLIST 第 24 条〕）+ **库外独立实测**（按 `AC-R21-02` 实测关键词及原话找回、部分记忆改词和原文核对，完整问句作体验观察（`ADR-114`）；千篇热查 P95 ≤ 400ms、保存可查 P95 ≤ 2s、记录冷启动首次全量解析耗时）。
