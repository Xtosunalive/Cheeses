# 12 架构与产品决策台账（精简活台账，每条 ≤ 3 行）

> **准入 3 问（满足至少一条才建 ADR）**：① 改存储/真身格式或安全/权限边界；② 增删核心依赖或自动化守卫红线；③ 改产品阶段范围或推翻既有 ADR。**UI 文案、间距、图标微调与普通 bugfix 不入 ADR。**
> **历史只读归档**：`v0.1–v2.2` 完整历史条目（`ADR-001`～`ADR-100`）已整段封存于 `docs/archive/contracts-v2.2-full/12-决策台账ADR.md`（只读），下方仅保留仍在生效的核心架构决策索引，新决策从 `ADR-101` 起追加。

---

## 一、核心常驻架构决策（`ADR-001`～`ADR-100` 现行生效精要）

| 编号 | 主题 | 生效裁决（人话 1–2 句） |
| :--- | :--- | :--- |
| **ADR-001/003/004** | 真身纯文本与只读保护 | 原始 `.md` 永久只读；概念/关系真身存 `ontology/` 与 `concepts/`（不可变 UUID），`block-patcher` 双区保护自由正文。 |
| **ADR-019/035** | 四唯一入口与串行写队列 | 读走 `Loader`、身份走 `Identity`、写走 `CommandService.runExclusive` 串行队列、查走 `Query`；发现器物理零写权。 |
| **ADR-032/033** | 单仓活契约与版本切片 | 施工期活契约与版本切片唯一真身在 `cheeses/docs/`；旧切片版本收官即冻结只读。 |
| **ADR-036/043/074** | AntD 6 原生与单源主题 | 全站复用 AntD 6 原生控件与 `antd-theme.ts` 单源主题；画布白底 + 侧栏浅灰，零裸色值与字号硬编码（`Rule 6/7`）。 |
| **ADR-047** | 同名软提醒与精确消歧 | 取消 `VAL-01` 重名 `422` 改 `200` 软提醒 + 8 位短 ID 防撞；同文档按行号精确消歧。 |
| **ADR-050/053** | 只读 MCP 安全双门 | `stdio` + `Streamable HTTP /mcp` 仅暴露 7 只读工具（`Rule 8`）；网关 `Origin/Host` + Bearer 鉴权，数据门先滤后计且越权统一返 `NOT_FOUND`。 |
| **ADR-063/080/084** | 视觉红线收敛 | 应用层唯一图标集 `lucide-react` + 通用动词纯图标；状态零彩底、圆点只表状态；Tailwind 标准字号类全清并封口 `Rule 7`（完整清单见 `docs/UI-CHECKLIST.md`）。 |
| **ADR-073** | 治理分层与策略解耦 | `Domain` 回归纯语义空间；`core/policy.ts` 四元组正交隔离 `ai_processing` 与 `mcp_exposure`，本机回环模型免云端目录白名单。 |
| **ADR-088–092** | `v2.0` 多人协作与双 SQLite | `collab.sqlite`（协作权威，永不自动删）与 `index.sqlite`（纯派生可重建）物理隔离；本地 `scrypt` 认证、TALOS 三档风险门、3-Way 自动合并、哈希审计链与 `tar` 整包 `sha256` 容灾。 |
| **ADR-093** | AI 输出有界与截断处置 | AI 结构化输出四分类（完整/未闭合/截断/畸形），缩量重试 1 次，持续截断写第 4 态水位并明确报 `502 AI_OUTPUT_TRUNCATED`。 |
| **ADR-094** | 作者隔离与 OIDC 延后 | 原文与候选按作者隔离（`member_source_dirs[]` 锁定）；MCP `get_source_excerpt` 改读确认快照；OIDC 延后至 `v3.0 M22`（当前未配返 `404`、部分配置启动 fail-closed，`v2.1.4` 清零休眠依赖）。 |
| **ADR-097/099** | 扫盘原子替换与生命周期/可观测 | `rebuildFromDisk` 保留既有 `wikilink` 候选并在重发现时单事务原子替换（消除并发读 `404`）；草稿 14 天/提案 30 天 TTL 回收；全链 `request_id / correlation_id` 贯通。 |
| **ADR-100** | `v2.2（M20）` MCP Agent-Ready 加固 | `check_answerable` 中文停用词与反向词元兜底；7 工具补 `ontology_version / last_scanned_at / truncated / content_trust / correlation_id`；`collab.sqlite "2.2.0"` 增 `mcp_tokens.expires_at` 过期即时 `401` 与令牌级审计归因。 |

---

## 二、`v2.3+` 新增决策记录（`ADR-101` 起）

| 编号 | 主题 | 状态 | 生效裁决（≤ 3 行） |
| :--- | :--- | :--- | :--- |
| **ADR-101** | 工程化地基收口：活契约瘦身、界面检查单与 4 项硬守卫 | 待确认（`2026-12-08`） | 精确字段/DDL/视觉以代码为真身，活契约压至 `≤80KB`、`AGENTS.md ≤100` 行；提炼 `docs/UI-CHECKLIST.md` 并在 `pnpm verify` / `.githooks/pre-push` 落地文档守卫、UI 彩底/动词按钮守卫、预览签收闸门与 4 主视图 Playwright 视觉基线。 |
| **ADR-102** | `v3.0` 定界与 3 条确定性原则纠偏（`M22–M24`） | 待确认（`2026-12-08`） | ① 守住「图谱与 MCP 永 0 未确认边」，放宽旧共现禁令允许独立只读切片 `domains/assist/`（纳入 `Rule 3` 禁写、`Rule 5c` 单向 `governance→assist`）产出共现‖已确认边拓扑只读建议与写入前预览；② 引入可选 `ontology.yaml#concept_types[]` 与 `Concept.type?`（旧库零迁移、推荐属性非必填）；③ 批量发现升单飞异步作业 `discovery_jobs` + 块缓存 + 运行期有限自动重试（前端入口与失败感知见 `ADR-103`），`decisions.yaml` 扩 4 `kind`，原回写飞轮与 OIDC 顺延 `v4.0`。 |
| **ADR-103** | `v3.0 M22` 否决设置页状态机，统一「AI 发现」工作现场至「数据源」（修订 `ADR-064 / ADR-083 / ADR-102`） | 已确认（`2026-12-08`，用户拍板） | M22 样稿审校否决在「设置 → 语义编译」常驻 5 步状态机与双恢复按钮，撤除旧「编译状态」卡使设置页回归纯静态配置（允许范围/策略开关/指令）；将批量与单篇「AI 发现」及文件级失败红点/原地「重试发现」统一收口「数据源」，详细错误归既有「运行日志」；后端仍守单飞 `409`、运行期有限自动重试（≤ 2 次）、块缓存复用与重启 `interrupted` 禁偷跑。 |
