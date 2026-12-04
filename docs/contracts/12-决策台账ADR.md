# 12 架构决策台账 ADR（活契约，只追加）

> **唯一真身声明**：自 `0.2` 起，本文件是 `cheeses` 架构与产品决策（ADR）的**唯一可写真身**（从控台仓 `D` 完整迁入 `ADR-001`–`ADR-032`）。规则：**按版本分段、只追加新条目，不回头篡改已落地历史条目**。

---

## `0.1` 阶段决策记录（`ADR-001` – `ADR-033`，已收官）

| 编号 | 决策主题 | 状态 | 一句话核心裁决 | 落点 |
| :--- | :--- | :--- | :--- | :--- |
| **ADR-001** | `0.1 / 0.2 / 1.0` 三期分流与 `0.1` 极致轻量化 | 已确认 | 砍出 `0.2` 治理增强档；`0.1` 聚焦 4 阶段跑通最小闭环 | `01 / 09` |
| **ADR-002** | 前置 `02.5` 骨架线框与视觉分层解耦 | 已确认 | `02.5` 用低保真线框与黄金剧本验证上游；`07` 只写契约与视觉规范给真实组件库 | `07` |
| **ADR-003** | `0.1` 纯内存派生索引（SQLite/FTS5 归 `0.2`） | 已确认 | `0.1` 用 `MemoryReadModelStore` 避开原生 C++ 编译与 10 表维护，`0.2` 原地换 `SqliteFtsReadModelStore` | `06` |
| **ADR-004** | 最小元骨架：3 核心对象 + 内嵌证据 `evidence[]` | 已确认 | 淘汰维度、固定模板、独立 `Provenance` 实体与 `parent_concept_id`；上下位唯一存 `relations.yaml`（`BROADER`），证据内嵌对象并带 `relative_path` | `06` |
| **ADR-005** | 知识粒度与两段式正文（守 SSOT + 接 Matt / LLM Wiki） | 已确认 | 概念页正文仅留 `## 要点`（确认与保存必填 ≥1 条，区块级替换）+ `## 说明与思考`（自由区）；绝不抄写静态关系/摘录副本 | `06 / 07` |
| **ADR-006** | `0.1` 关系唯一来源 = 已确认概念间人工新建 | 已确认 | 双链发现只产 `pending` 概念，严禁共现待审关系与同标签假边；关系端点仅限 `certified` 概念 | `01` |
| **ADR-007** | `pending` 不落 `concepts/` 且按钮按状态互斥 | 已确认 | `pending` 驻留纯内存，隐藏「保存」、只显「确认并落盘 / 忽略」；`certified` 只显「保存」、隐藏「确认 / 忽略」；认证单向 `pending → certified` | `01 / 07` |
| **ADR-008** | 删文自动清退、删概念级联清理与目录隔离扫描 | 已确认 | 扫描排除 `concepts/ / ontology/`；删笔记自动清退 `sources.yaml` 并保概念；Obsidian 删概念页自动级联清 `relations.yaml` 悬空边 | `01 / 06` |
| **ADR-009** | `0.1` 手动扫盘与用户自控 Git（监听/自动 Git 归 `0.2`） | 已确认 | `0.1` 以 `POST /api/documents/register`（纯登记不上传）+ `POST /api/library/scan` 替代 `chokidar`，真身由用户自控 Git | `07` |
| **ADR-010** | `decisions.yaml` 精确驳回指纹 | 已确认 | `fingerprint = "concept:" + normalizeTerm(name)` 绑定 `document_id + document_hash`，同篇他词不受影响，原文未改永不复活 | `06` |
| **ADR-011** | `shadcn/ui + Radix Colors` + `auto-ontology` 3 视图骨架 | 已由 ADR-021/022 替代 | 初期原型拟用 `shadcn/ui + Radix Colors`，`0.1.4–0.1.5` 已切换为 `Ant Design 6（antd + @ant-design/icons）` 全局单源主题，保留 `auto-ontology` 3 视图骨架 | `07` |
| **ADR-012** | 4 关单文件原子写、`409` 防覆盖与版本自愈 | 已确认 | 写前验 `file_sha256` 冲突报 `409`；`block-patcher` 区块级替换保护自由正文；仅 4 类正式知识变更递增 `ontology_version` 且重载 `max(...)` 自愈 | `06 / 07` |
| **ADR-013** | 四个唯一入口与 1.0 权限预留接缝 | 已确认 | `Loader / Identity / Command / Query` 收口，`discovery` 禁引 `command`；保留 `AuthContext` 与 `Domain.ai_accessible: false` | `AGENTS` |
| **ADR-014** | 0.x 未上线零兼容层纪律 | 已确认 | 发现设计失误直接干净重构，不留历史废弃兼容垫片 | `AGENTS` |
| **ADR-015** | `0.1` 时期 3+2 薄施工底稿机制 | 已由 ADR-032/033 演进 | `0.1` 期用 3+2 拼接包喂给施工 AI；`0.2` 起升级为 `cheeses/docs/contracts/` 4 份单源活契约 + `releases/` 版本范围书 | `AGENTS` |
| **ADR-016** | `1.0` AI 消费与开放互操作边界 | 预留 | `1.0` 引入 `check_answerable`、目录对照门、MCP 只读工具与 Apache Ossie YAML 导出 | `D 路线图` |
| **ADR-017** | `0.1.1` 实测体验收敛（文档概念进侧栏、图谱浮卡分层属性、过期横幅自消隐） | 已确认 | 文档详情将「本文概念」移入右侧 `SidePanel`；图谱 `ActiveExpansionCard` 增分级 `properties` 与单行出处直达；写操作自动清除旧扫描提示条 | `07` |
| **ADR-018** | 别名语义边界与 `0.2` 概念合并分流 | 已确认 | 严守「别名 = 同义等价（非语义关系）」；同域别名冲突检测与概念合并流（`retired + replaced_by`）留至 `0.2 M6` | `D 0.2` |
| **ADR-019** | `0.1.2` 图谱默认全图总览与点空白退回全图 | 已确认 | 图谱默认全图展示全部已确认概念与显式关系；单击高亮 1 跳邻域；聚焦 1 跳后点画布空白处（或 `Esc`）直接退回全图 | `07` |
| **ADR-020** | `0.1.3` 安全/并发加固与架构红线自动守门 | 已确认 | 硬锁仅允许回环地址（`127.0.0.1/localhost/::1`）；`scanLibrary` 纳入 `CommandService.runExclusive`；新增 `architecture-boundaries.test.ts` 守 4 条依赖红线；补顶栏主题切换 | `07 / 测试` |
| **ADR-021** | `0.1.4` 切换真实 Ant Design 6 组件库与文档库非阻塞抽屉 | 已确认 | 用真实 `Ant Design 6`（`antd@6` + `@ant-design/icons`）替换手搓控件；文档库点击概念滑出非阻塞抽屉（`<Drawer getContainer={false} mask={false} />`）对照原文编辑 | `07` |
| **ADR-022** | `0.1.5` 全局单源 Ant Design 6 主题与文档库分色轻阅读卡 | 已确认 | 抽出全局唯一主题源 `antd-theme.ts` 并移除 `lucide-react` 与原生 `<select>`；文档库落地 8 色分色（别名同色）、双向点击高亮全文位置与侧栏原地轻阅读卡 | `01 / 07` |
| **ADR-023** | `0.1.6` 修复 Tailwind v4 × AntD 样式层、统一 `12/14/18px`、划词建概念与原文标签提取 | 已确认 | 移除越级覆盖 AntD 边框的全局 `border-color` 重置，统一 `12/14/18px` 字阶；新增划词新建概念（零改原 `.md`）与后端 `source_tags` 提取复用 | `01 / 07` |
| **ADR-024** | `0.1.7` 全站信息层级收敛、路径去重与中文文案/行号规范 | 已确认 | 顶栏同名去重；去文档 H1 重复路径；「本文概念」按状态分组且按行号升序；全站统一 `L1 / L4` 与全角括号 `（）` | `07` |
| **ADR-025** | `0.1.8` 文档划词脱离正文流悬浮工具条与「关联已有概念」 | 已确认 | 升级为 Portal 悬浮工具条（复制 / 新建概念 / 关联已有），后端新增 `PATCH append_evidence`（幂等追加、零改原 `.md`） | `01 / 07` |
| **ADR-026** | `0.1.9` 划词浮层改侧边弹出、修复「关联已有」闪退与活跃文档表格定宽 | 已确认 | 浮条默认选区右侧弹出（避让桌面 AI 工具条）；阻断 Portal `mouseup` 冒泡修复闪退；命中已有概念保留「另建」入口；表格 `tableLayout="fixed"` 防残缺 | `07` |
| **ADR-027** | `0.1.10` 全站统一紧凑 `[↗ Obsidian]` 跳转按钮并移除侧栏重复路径区块 | 已确认 | 文档详情、概念详情与图谱浮卡统一复用 `ObsidianFileActions` 紧凑 `[↗ Obsidian]` 按钮（Tooltip 显完整路径），去除侧栏重复路径框 | `07` |
| **ADR-028** | `0.1.11` 修复已高亮概念词无法划选并打通同形异义「另建」闭环 | 已确认 | 概念高亮词改非聚焦 `inline select-text` `<span>` 并区分单击与拖选、自动剥离 `[[...]]`，支持直接拖选已高亮词点「另建」；E2E 补真实 `page.mouse` 拖选用例 | `01 / 07` |
| **ADR-029** | `0.1.12` 收口：单域重名文案去误导与多知识域同名共存排入 `0.2` M6 | 已确认 | `0.1` 坚持单知识域轻量收口，多知识域选择/新建与跨知识域同名共存正式排入 `0.2 M6`；`VAL-01` 重名提示改为清晰的区分后缀指引，「另建」自动聚焦名称框 | `01 / D 0.2` |
| **ADR-030** | `0.1.13` 终审补账与推送控台仓 `D`：锁定 `12/14/18px` 字号与独立 API E2E 契约 | 已确认 | 用户正式拍板维持 `12/14/18px` 基线；补全 `01` 5 项增强与 4 条新 `AC`、`02.5` 14 项动作表与 `api-e2e.ts` 第 8 项契约回归；推送 `D` 仓至远端 | `01 / 07 / E2E` |
| **ADR-031** | `0.1.14` 补全剧本 6 全链条对账、独立 Playwright 第 4 条用例与 CI 上线 | 已确认 | 增补「剧本 6」贯穿 `01 / 02.5 / 10`；`browser.spec.ts` 新增独立第 4 条剧本 6 用例；启用 `.github/workflows/ci.yml` 并双仓推送至 GitHub | `01 / E2E / CI` |
| **ADR-032** | `0.2` 起实行「4 份活契约单源归仓 + 里程碑快照分级 + 文档级 SSOT」 | 已确认 | 仅 4 份活契约以 `cheeses/docs/contracts/` 为唯一真身随 PR 同步，其余文档降级为里程碑快照；规则写入 `AGENTS.md` 与 `D` 控台 | `AGENTS / 控台` |
| **ADR-033** | 物理落地 `cheeses/docs/{releases,contracts,archive}` 结构并清理 `D` 仓 5 处版本串味 | 已确认 | 将旧 5 份 `0.1` 手工拼接底稿归档至 `cheeses/docs/archive/`，物理建立 `docs/releases/v0.1.md` 与 `docs/contracts/{01,06,07,12}` 4 份纯净当期活契约；同步修复 `D` 仓 `08 / 09×3 / 11` 的 5 处跨版本串味并在 `D` 与 `AGENTS.md` 固化「改 `D` 还是改 `cheeses`」速查路由表 | `cheeses/docs / D` |
| **ADR-034** | 重构 `D` 仓为 `00`～`08` 唯一阶段骨架，16 份元素规范唯一归属阶段并直链 `cheeses` | 已确认 | 消除 `D` 仓 7/8/14 套阶段编号冲突：提级 `00-项目管理体系/`（`元素规范/` 齐备 16 份独立定义卡并在 `A开发体系流程` 总地图按阶段唯一归属），补齐 `06-版本规划与AI施工/` 与 `08-试运行、决策与版本迭代/`，去除冗余阶段壳文件，全量 `cheeses` 路径升级为可点击直链，`设计进度.base` 升级为 4 值真身归属枚举且 `属性待补=0` | `D/00~08 / AGENTS` |
| **ADR-035** | 新增 `cheeses/docs/ARCHITECTURE.md` 实现代码仓单仓自洽开发 | 已确认 | 确立「`D` 仓管全生命周期进度与方法论、`cheeses` 单仓独立交付施工」分工；在 `cheeses/docs/` 新增 1 页精炼 `ARCHITECTURE.md`（收敛 `00/02/03/04/05` 架构、对象状态机、4 条依赖红线与分期技术栈），仅在大版本换版（`0.1→0.2→1.0`）时刷新一次，不复抄活契约易变明细 | `ARCHITECTURE / AGENTS / D` |

---

## `0.2` 阶段决策记录（`ADR-036+`，规划定稿期）

| 编号 | 决策主题 | 状态 | 一句话核心裁决 | 落点 |
| :--- | :--- | :--- | :--- | :--- |
| **ADR-036** | Ant Design 6 全栈原生复用铁律、单源 `cssVar` Token 与前端 4 项清债 | 已确认 | 外壳/导航/目录树/表单/Toast 全面改用 AntD 6 原生组件（`Layout/Menu/Tree.DirectoryTree/Form/Select(tags)/AutoComplete/App.useApp()`），废 `cmdk`；以 AntD 6 原生 `cssVar` + `useToken()` 为唯一 Token 真身，删 `theme.css` 手抄色值变量与 263 处绑定、删 `.t-13/.t-16` 旧名，清理 `class-variance-authority`、前端无用 `hono` 与 `TONE_STYLE_VARS` 死导出 | `05 / 07 / M4` |
| **ADR-037** | 对齐 `auto-ontology` 独立分框阅读/编辑态、悬浮 `⌘K` 与分级轻通知 | 已确认 | 已确认概念页实行「默认独立分框只读态 ↔ 点编辑切表单态」+ 2 列瓦片自由属性 + 返回原页；全局悬浮 `⌘K` 聚合搜索；撤出顶栏手动扫盘/重建按钮与全宽横幅，改轻量自动同步胶囊与右上角自动消隐 Toast；概念库增 4 维分组、文档库对齐 `文档源→目录→.md` 三层钻取 | `01 / 07 / M4+M6` |
| **ADR-038** | 同形异义按行号证据消歧并取消 `VAL-01` 同名硬拦截 | 已确认 | 概念主键唯一认 UUID，取消同域同名 `422` 硬拦截改软提醒放行并短 ID 防撞文件名；同文档不同行按 `evidence[].locator` 精确分色与独立阅读卡，列表/划词多候选自动带简介/域消歧；双链发现跳过已有活跃概念与已绑定行防止重复吐 `pending` | `01 / 02 / 06 / 07` |
| **ADR-039** | 废除库内手动登记，升级多根白名单外部只读源与正交三维文档状态 | 已确认 | 移除 `POST /api/documents/register`，升级为外部只读源目录挂载（真身与 Git 仅存逻辑源别名 `source_root` + 相对路径，本机绝对路径独存 `.gitignore` 的 `.cheeses/local-mounts.yaml`）；文档状态按「黑名单位 × 挂载位 × 同步态」三维正交判定，移出黑名单或重新挂载不丢漂移 | `01 / 02 / 03 / 04 / 06` |
| **ADR-040** | `0.2` 范围边界锁死与治理闭环规则（`term_families` 归 `1.0`、Delta Undo、仅回退真身） | 已确认 | `⌘K` 归 `0.2 M4`、`term_families` 语义同义归族统一归 `1.0 M8`；规则批次撤销采用 Delta Undo、纯停用可恢复与合并不可逆、Git 版本回退严格仅恢复 `ontology/ + concepts/`（其中规则/合并/Git UI 随 `ADR-042` 移入 `1.1+` 按需扩展池） | `01 / 02 / 03 / 06 / 09` |
| **ADR-041** | SQLite 驱动裁决选 B：`0.2` 维持 `better-sqlite3`，`1.1+` 评估迁移 `node:sqlite` | 已确认 | `better-sqlite3` 在 M4 已装通且全测通过，中途换驱动收益低风险高，延至 `1.1+`（Node 稳定期按需）评估切换 `node:sqlite`；`M4` 补齐 `synchronous = NORMAL` 与 `busy_timeout = 5000`，读索引遇坏行自动标记整库重建；`M5` 采用轻量 `sync_logs` 表记录同步流水 | `06 / M4 / M5` |
| **ADR-042** | `0.2` 范围收敛瘦身并直通 `1.0`（重治理统一后移 `1.1+` 按需扩展池） | 已确认 | 确立路线 **`0.2（M4–M6）→ 直接进 1.0（AI + MCP）→ 1.1+（按需扩展池）`**：`0.2` 严格聚焦 **M4（已收口）+ M5（`chokidar` 自动同步、`sync_logs` 同步胶囊、目录黑名单、删旧 `register`、`Tree.DirectoryTree` 文档树与语义排版原语）+ M6（同文档按行号区分同形异义并取消同名 `422` 硬拦、概念库 4 维分组、出处按文档聚合、200 篇轻量冒烟）**；外部只读源挂载、`simple-git` UI、多文件 `.tmp` 回滚、`jsdiff` 合并抽屉、`Sigma.js v3` + BFS、「筛选与规则」与「设置」大页、`partial/retired` 合并流、千篇压测统一后移 **`1.1+（按需）`** | `01 / 06 / 07 / v0.2 / D` |
| **ADR-043** | 前端视觉“照抄现成 + 全局锁主题 + 自动化 Rule 7 拦截”（不手建薄壳），`Tree.DirectoryTree` 提前至 M5 | 已确认 | 严守 `ADR-036` 零重复造轮子：**不手建自造排版/卡片薄壳**，直接全站启用 AntD 6 原生 `Typography`（`Title / Text / Paragraph` 自带 `ellipsis={{ tooltip: true }}`，覆盖 `auto-ontology/common/Text.tsx` 核心能力）、`Card`、`Descriptions / Statistic`；将 `auto-ontology` 4 阶文字对比色（亮色 `#252a30 / #4c5054 / #85878a / #b3b4b7`、暗色高对比 zinc 阶）、灰底白框层级及 `Typography / Card / Tree（titleHeight:36）/ Tag / Table` 默认组件参数一次性锁死在 `apps/web/src/lib/antd-theme.ts`；在 `architecture-boundaries.test.ts` 新增 **Rule 7（开发期自动变红拦截）**：清零并删除 `.t-12/.t-14/.t-18`（175 处散写归零），禁止业务组件硬编码 `fontSize:` 或 `text-[...px]`（仅白名单放行 `GraphCanvas.tsx` SVG 与 `antd-theme.ts`）；将 `DocumentTreeSidebar` 替换为 AntD `Tree.DirectoryTree + Splitter + Dropdown` 提前至 **`M5`** 与目录黑名单一次落地 | `07 / ARCHITECTURE / AGENTS / M5 / M6` |
| **ADR-044** | M5 实机交互收敛：左侧导航恢复原生悬停自动收放、排除目录收口至文档树底部「已排除目录」折叠区并支持拖拽排除 | 已确认 | ① `AppSideNav` 基于 AntD 6 原生 `Layout.Sider + Menu + Badge` 恢复默认窄图标收起 + 悬停自动浮层展开；② 活跃文档树与活跃汇总表默认不显示已排除目录（排除后即时从活跃树移出）；③ 撤除顶栏同步胶囊中的独立黑名单弹窗，将人工排除目录与系统自动排除说明统一收口在文档树底部默认收起的原生 AntD `Collapse`「已排除目录」区域，支持原生 `Tree.DirectoryTree` 目录拖拽至该区域完成排除（辅以右键菜单兜底），展开后一键「取消排除」恢复纳管；④ 彻底清理文档树外层手搓按钮与白框嵌套，保证横向单行省略不截断 | `01 / 07 / v0.2 / M5` |
| **ADR-045** | M5 终审实机定型：1:1 复刻 `auto-ontology` `NavRail` 与 `BackPanelLayout + DataTree` 并根治真机拖拽排除失效 | 已确认 | 实机复测确认 AntD `Menu` 收起/展开图标忽大忽小、`Badge` 飘边突兀、`Tree.DirectoryTree` 缩进浪费且 `rc-tree` 吞真机 HTML5 drop 事件。据此拍板：① `AppSideNav` 1:1 复刻 `auto-ontology` `NavRail`（`48px` 窄栏悬停 `200ms` 浮层展开至 `180px`、图标恒定尺寸与左对齐零跳变、**彻底去掉导航栏角标**）；② 文档库左侧树 1:1 复刻 `auto-ontology` `BackPanelLayout + DataTree`（默认 `300px` 可经 `Splitter` 调宽至 `480px` 且支持一键收起为 `32px` 竖条，每层 `12px` 紧凑缩进，行尾零常驻占位，去大红「改」圆点改 `6px` 琥珀点，目录展开态持久化，采用原生 HTML5 `draggable` 显式设 `effectAllowed="move"` 与 `DRAG_DIR_MIME + text/plain` 根治拖拽松手不发请求）；③ 全站色板/字阶与通用控件（`Dropdown/Collapse/Tooltip/Button/Typography/Splitter`）仍 100% 走 AntD 6 + `antd-theme.ts`（Rule 6/7 零豁免） | `07 / 12 / v0.2 / M5` |
| **ADR-046** | M5 终验细节收敛：顶栏同步入口极简图标化（方案 A）、活跃表去目录列、打开文件顶栏仅显目录与自动同步去重去噪 | 已确认 | ① 按 `ADR-042` 路线整个 `0.2` 与 `1.0` 无「设置」大页，顶栏同步入口采用方案 A 长期形态：撤除「自动同步中」文字改纯同步图标 + 贴角细状态点（与主题切换图标视觉齐平），浮层撤除「实时监听已开启」与右上角日期时间，仅留精简同步记录与底部「立即校准｜重建搜索索引」；② 活跃原始文档表移除冗余「目录」列（仅保留文档名 / 状态 / 关联概念），打开文档时顶栏面包屑仅展示所属目录层级（不重复文件名）；③ 前后端四层联防消除已排除目录缓存闪现；`formatSyncSummary` 去零值噪声，`runSyncedScan("watcher")` 引入状态指纹比对跳过无变化补跑轮日志（单次移动文件不再刷出两条自动同步记录），`unlink` 采用 `100ms` 快速防抖 | `01 / 07 / 12 / v0.2 / M5` |

| **ADR-047** | M6 设计与 UX 定型：内联同名软提醒、多候选侧边浮卡、Tabs 右侧 4 维分组、出处按文档聚合直跳行号与 `200` 软提醒协议 | 已确认 | ① 1A：创建/确认/编辑概念表单输入期实时比对并在名称下方展内联黄色 `Alert` 软提醒（无重名零噪声），下拉 `Select`（关系终点/关联已有/图谱中心）展示名称 + 简介副标题、`⌘K` 命中概念名回显 `summary`、文档侧栏仅在本文出现同名概念时展示截断简介；② 2A：划词或点击未绑定多义 `[[双链]]` 命中 ≥2 同名概念时在侧边浮条原地展开紧凑多候选卡片（色点 + 名称 + 简介 + `查看 / 关联此句` + 顶行 `另建`），屏蔽多候选态滚动误关；③ 3A：概念库状态 `Tabs` 右侧 `tabBarExtraContent` 放原生 `Segmented`（平铺 / 知识域 / 目录 / 文件）+ 透明底 `Collapse`（≤8 组全展开、>8 组展前 3 组），跨多目录/文件概念出现在各关联组并标「跨 N 篇」同时总计数去重，无来源归「独立概念（无来源文档）」；④ 4A：概念详情出处按文档聚合为 `Collapse`（≤3 篇全展开、>3 篇展前 2 篇），行号升序点击直跳 `#/documents/:id?line=N&from_concept=ID` 高亮目标行并在标题栏按需提供「← 返回概念」；⑤ 5A：`VAL-01` 取消同名 `422` 硬拦（空名仍 `422`），写接口直接 `200` 按 8 位短 UUID 防撞文件名落盘并返回 `duplicate_warning?`；双链发现优先按 `evidence[].locator` 行号精确绑定并跳过已有活跃概念，杜绝重复吐 `pending` | `06 / 07 / 12 / v0.2 / M6` |

---

## `1.0` 阶段决策记录（`ADR-048+`，设计定稿期）

| 编号 | 决策主题 | 状态 | 一句话核心裁决 | 落点 |
| :--- | :--- | :--- | :--- | :--- |
| **ADR-048** | `v1.0` 精干范围定界、`M8–M10` 三阶段拆包与 `1.1+ / 2.0` 分流 | 已确认 | `1.0` 聚焦「单人本机受控 AI 引擎 + 安全加固本机 MCP 只读消费」，拆为 `M8（AI 安全底座/逻辑知识域/结构化 PII/极简设置/前端 P0 防误写）→ M9（两阶段发现/同义归并/候选关系/LLM Wiki）→ M10（本机 MCP 只读消费与防假绿终验）` 三阶段；原 `M9`（多人三角色/服务化/动态风险/哈希审计链）与原 `R11`（整包 `sha256` 备份恢复，含集合等价校验、`check/run` 两段式与 `.partial` 重命名）移入 **`2.0`**；Apache Ossie 双向交换、Web 聊天问答页、375px 手机/完整读屏、关系类型配置 UI、推荐属性软模板、Splink 归族与断点引擎移入 **`1.1+`** 按需池 | `00 / 01 / 09 / v1.0` |
| **ADR-049** | 渐进式生长型本体与逻辑知识域（Zones）设计 | 已确认 | 守住「3 核心对象 + 自由属性 + 默认 5 种通用关系」，绝不搬企业级多类硬拆（`node_types`）与元数据渲染（`screen_contracts`）；`ontology.yaml#relation_types` 支持追加自定义关系类型与 `acyclic / ai_candidate` 轻开关（`VAL-02` 泛化至全部 `acyclic: true` 类型）；知识域废除物理目录最长前缀互斥，升级为生长型逻辑空间，按 `match_tags[]`（匹配概念 `tags` 与原文 `source_tags[]`）+ 概念归属 + 可选 `linked_doc_ids / linked_dir_prefixes` 多维多对多关联，文档与概念授权遵循多域全授权 Fail-Closed（`ai_accessible_all`） | `00 / 01 / 02 / 06 / 07` |
| **ADR-050** | 未确认 AI 提案本机隔离、安全私有配置分治与 4+1 权限隔离门 | 已确认 | 全部未确认 AI 提案（`ai_runs / pending_concepts / synonym_clusters / pending_relations / wiki_drafts`）与 `ai_audit_logs` 仅驻留本机 `.cheeses/index.sqlite`，绝不污染 `ontology/ / concepts/` 与 Git；MCP 随机令牌、结构化 PII 规则与白名单、审计保留天数独存 `0600` `.cheeses/local-security.json`（`.gitignore`）；正式激活 `AuthContext` 双角色 `LocalOwner / AIConsumer`（坏凭据 `401` 严拒不降级），确立「网关门 / API 门 / AI 工具门 / 数据门 + 出域与落盘门」及 **8 条自动化架构守卫**（`Rule 3` 扩至 `domains/{discovery,ai,mcp}` 物理禁导 `core/command`，`Rule 8` 锁死 MCP 7 工具唯一白名单与 `routes-audit` 鉴权巡检） | `02 / 03 / 04 / 06 / M8` |
| **ADR-051** | 按任务 OpenAI-Compatible 原生 `fetch`、`zod` v4 升级、结构化可逆 PII 策略开关与可调期审计 | 已确认 | 采用 Node 22 原生 `fetch` 自封装极薄 OpenAI-Compatible 客户端（强制 `redirect: "error"` 防 SSRF、`${VAR}` 密钥独存 `.env` 并用原生 `process.loadEnvFile()` 加载、单任务留空即关闭、连通测试绝不回落）+ `pino redact` 出口脱敏；升级 `zod` v4 以原生 `z.toJSONSchema()` 一份契约喂 HTTP / MCP / LLM 三处；取消一次性阻塞 PII 大弹窗，改设置页策略开关（默认单次内存可逆占位符脱敏还原不落占位符 / 严格自动跳过）+ 4 项内置规则（MIT `gitleaks` 密钥子集 + 中文规则）+ `[+ 新建个人信息项]` 结构化 CRUD + 误报白名单；`ai_audit_logs` 按 OTel GenAI 约定不记正文且按可调保留天数自动过期清理 | `05 / 06 / 07 / 08 / M8` |
| **ADR-052** | 两阶段按需增量 LLM 发现、防幻觉硬门与 LLM Wiki 双指纹 CAS 落盘 | 已确认 | 按 `(document_id, content_hash)` 手动按需增量发现（绝不随保存或定时偷跑），长笔记按 Markdown 标题 ~6,000 字切块保留真实 `L<n>` 行号、低并发 2；笔记进 Prompt 过清洗与不可信数据围栏，权限/知识域字段严禁入 LLM Schema；统一 `response_format: { type: "json_object" }` + Zod 校验首次失败回喂重试最多 1 次、仍失败整批作废；确定性候选硬门（`VAL-08`）执行字节级原文核验、上下文端点核验、`ai_candidate` 与 `decisions.yaml`（含关系驳回指纹）过滤；同义归并仅支持 `merge_pending / attach_certified` 不引 `retired`；Wiki 草稿空默认填充、有手写默认追加，落盘校验 `draft_sha256 + base_file_sha256`（CAS + `409`）并经 `block-patcher` 双区保护；固化 6 类离线防假绿对抗评测夹具与可选真机冒烟缺失率 > 5% 拒出结论门禁 | `01 / 06 / 08 / 10 / M9` |
| **ADR-053** | 安全加固的双形态本机 MCP 只读消费与确定性三态可答性预检 | 已确认 | 采用官方 `@modelcontextprotocol/sdk` 同时提供 `stdio`（独立只读入口 `mcp-stdio.ts`）与 `POST /mcp` Streamable HTTP；`/mcp` 强制 `Origin/Host` 校验（`403`）+ 本机随机 Bearer 令牌（`401` 严拒不降级）；结构性仅注册 `L0/L1/L2` 7 个只读工具（移除旧稿 `ask_question`，0 写工具）；读侧单点门禁将 `active + certified + valid + ai_accessible_all=1` 下推至 SQL 查前过滤（`search_concepts` 先滤再计数，直查未授权/`pending`/`invalid` 统一返 `NOT_FOUND` 防存在性泄露）；`check_answerable` 采用确定性分词 + FTS5 + 别名匹配（≤200ms、0 Token）返回 `covered / partial / uncovered` 三态并与设置页单行试测框共用，Web 端不造聊天页 | `01 / 04 / 07 / 08 / M10` |
| **ADR-054** | 顶栏退役同步图标（演进 `ADR-046`）、1:1 `auto-ontology` 底部极简设置 4 项与 `AC-R7-07` 前端 P0 防误写加固 | 已确认 | ① 正式退役并删除顶栏 `[⟳·]` 同步状态图标（顶栏仅留 `⌘K` 与主题切换），将 `sync_logs` 文件同步流水并入「设置 → 模型、MCP 与日志」统一运行与审计流水，并将兜底「立即校准｜重建搜索索引」收进设置；② 左侧 `NavRail` 底部新增 1:1 `auto-ontology` 齿轮图标「设置」及 4 个极简子页（`知识域` / `AI 发现与编译` / `敏感信息保护（PII）` / `模型、MCP 与日志`），3 业务主视图不变；③ 落地 UI/UX 评审核心加固（`AC-R7-07`）：概念详情与抽屉 `key={conceptId}` 防跨概念串态、全出口 `useUnsavedGuard + beforeunload`、永久忽略/删除统一 `Popconfirm` 与删关系 Toast、四态（加载/错误带重试/真空/有数据）、`antd-theme.ts` 可读文字对比度校准 ≥ WCAG AA 4.5:1、`⌘K` `combobox/listbox` ARIA、程序化标签与唯一 `h1`、`min(480px, 100vw)` 抽屉宽 | `01 / 07 / 10 / M8` |
