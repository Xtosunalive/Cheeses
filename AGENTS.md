# AGENTS.md — cheeses 施工宪章（`0.2 治理增强`）

> **优先级**：本文件 > 仓内其他说明性文档。任何在本仓施工的 Agent（包括 `zcode` 与并行子代理）开工前必须先读本文件、`docs/ARCHITECTURE.md`、`docs/releases/v0.2.md` 与 `docs/contracts/` 4 份活契约。

## 1. 单仓文档路由（单源真身，无需外挂 `D` 仓即可独立施工）
- **`docs/ARCHITECTURE.md`**：`0.2` 单仓架构、物理目录模块化约束、7 条自动化红线与技术栈总览（大版本换版刷新一次）。
- **`docs/releases/v0.2.md`**：`0.2` 当期精干范围（`M4–M6`，完成后直进 `1.0`）、多 Agent 并行任务书与人工验收对照单（`v0.1.md` 已冻结只读）。
- **`docs/contracts/`（4 份唯一可写活契约，随功能 PR 原子同步，严禁回抄 `D` 仓旧稿）**：
  - `docs/contracts/01-需求与黄金剧本.md`（`R1–R7`、`剧本 1–9`、`AC-R1~R7`、`EC-01~08 & EC-11`）
  - `docs/contracts/06-数据结构与存储.md`（存储分区、真身 Schema、`VAL-01~06`、`SQLite + FTS5 + sync_logs` DDL）
  - `docs/contracts/07-交互动作与接口视觉.md`（3 入口核心动作表、全部 HTTP API、AntD 6 原生复用与 `antd-theme.ts` 全局主题铁律）
  - `docs/contracts/12-决策台账ADR.md`（`ADR-001`–`ADR-043+`，只追加不篡改历史）
- **`docs/archive/`**：`0.1` 初期旧 `3+2` 拼接底稿（永久只读，禁止修改或回引）。
- **文档级 SSOT**：易变清单与数量只写在对应活契约中，严禁跨文件复抄数字；发现代码或任务要求与活契约/已签收 ADR 冲突，**立即停手汇报**，先裁决改契约再改代码。

## 2. 分工、裁决边界与多 Agent 并行写锁
- **技术实现由 Agent 全权闭环**（路径、库 API、错误处理、并发、幂等、测试、拆模块），不把技术选择题反抛给用户。
- **以下改动必须停手请示用户裁决**：改变产品语义、责任边界、业务取舍、阶段范围或已签收 ADR 目标；未经许可不得提前引入 `1.0` AI SDK / `term_families` / MCP 或新增非规划第三方 UI 库。
- **多 Agent 零冲突写锁纪律**（详见 `docs/releases/v0.2.md`）：
  - `Agent-Contract` 先锁定 `packages/shared/`、`boot/`、`core/`、`test/core/` 并跑绿底座；
  - 随后 3 路严格按物理目录隔离并行：`Agent-Server`（只写 `domains/ + routes/ + test/api/`）、`Agent-Web`（只写 `apps/web/`）、`Agent-QA`（只写 `tests/e2e/ + tests/perf/`，严禁改业务源码）；
  - 合入后必须由**全新只读上下文审查子代理**复核 `git diff` 输出《独立复核卡》，严禁写码会话自审自签。
- **GitHub 看板纪律（`Xtosunalive/Cheeses`）**：
  - AI 可贴状态标签与写实测证据评论，**严禁执行 `gh issue close`、严禁关闭 Milestone、严禁在 commit message 写 `fixes #N` / `closes #N` / `resolves #N`**（只写 `#N`）。
  - **公开脱敏红线**：Issue、评论、代码、夹具与 commit message 严禁出现本机绝对路径、密钥或真实个人笔记内容。

## 3. 不可突破的 7 条 `0.2` 代码铁律
1. **四个唯一入口与 6 关串行写路径**：读走 `Loader`、身份走 `Identity`、一切正式写走 `Command`（多根白名单沙箱 → `VAL-01~06` → `file_sha256` 409/`jsdiff` 载荷 → 自写抑制 + 多文件 `.tmp` 事务回滚 → SQLite 单事务刷新 → 异步防风暴 `simple-git` + `audit.jsonl`）、查走 `Query`。
2. **多根只读与 Git 零本机绝对路径**：外部只读源严禁任何写操作（越界返 `403`）；所有写入 `ontology/` 与 `concepts/` 的路径仅允许 `source_root` 逻辑别名 + 相对路径，本机绝对路径映射独存 `.gitignore` 忽略的 `.cheeses/local-mounts.yaml`；Git 版本回退**严格只恢复 `ontology/ + concepts/`**，绝不碰用户原始 `.md`。
3. **SSOT、按行消歧与保护自由正文**：上下位唯一存 `relations.yaml`（`BROADER`）；证据唯一内嵌 `evidence[]`；概念唯一身份是 UUID，同名短 ID 防撞且按 `evidence[].locator` 行号精确消歧；保存概念禁传自由正文，`block-patcher` 只替换 `## 要点` 块；规则撤销采用 Delta Undo 绝不误抹后续手改。
4. **物理目录模块化与 7 条自动化守卫**：单业务文件/前端组件原则 **≤ 400 行**（薄路由 ≤ 200 行）；后端 `domains/<A>` 禁深导 `domains/<B>/*` 私有文件，前端 `features/<A>` 禁深导 `features/<B>/*` 私有组件，路由禁直引 `fs / better-sqlite3 / simple-git`，由 `architecture-boundaries.test.ts`（含 Rule 7 视觉排版守卫）与 `knip` 强制守门。
5. **Ant Design 6 全栈原生复用、全局锁死 `antd-theme.ts` 与 Rule 7 防漂移（`ADR-036 / ADR-037 / ADR-043`）**：
   - 外壳/导航/排版/卡片/目录树/表单/Toast/`⌘K` 搜索一律采用 AntD 6 原生组件（`Layout/Menu/Badge/Typography(Title/Text/Paragraph 含 ellipsis.tooltip)/Card/Descriptions/Statistic/Tree.DirectoryTree/Splitter/Dropdown/Form/Form.List/Select(tags)/AutoComplete/App.useApp()/Popover/Modal/Segmented/Collapse`），**严禁手造排版或卡片二次薄壳、严禁引入 `cmdk`**；
   - **视觉参数唯一收口在 `antd-theme.ts`（`ADR-043`）**：直抄 `auto-ontology` 4 阶文字对比色（亮色 `#252a30 / #4c5054 / #85878a / #b3b4b7`、暗色高对比 zinc 阶）、灰底白框层级及 `Typography / Card / Tree(titleHeight:36) / Tag / Table` 默认组件参数，业务页面不再局部打 padding/字号/margin 补丁；
   - **自动化 Rule 7 拦截（`M5` 起清零生效）**：清零并删除 `.t-12 / .t-14 / .t-18`，业务组件禁止硬编码 `fontSize:` 或 Tailwind 任意字号 `text-[...px]`（白名单仅放行 `GraphCanvas.tsx` SVG 与 `antd-theme.ts`）；**禁止双套 `theme.css` 手抄色值与 `bg/text-[var(--` 写法**，Tailwind 严格仅写布局与间距；
   - 严守独立分框阅读/编辑态分离、统一紧凑 `[↗ Obsidian]`、0 中点、0 左侧彩条、0 底层黑话。
6. **0.x 零兼容层与分期红线**：废弃旧接口（如 `POST /api/documents/register`）、旧样式与死依赖整链删净；`0.2` 严禁安装任何 AI SDK 或引入 `term_families` / MCP。
7. **测试隔离与实证分级**：全部测试强制运行在 `os.tmpdir()`；严禁把单测/Mock 绿跨级宣称「端到端/签收就绪」；前端交付须附隔离实例浅/深双主题真机截图并显式列出「本次未验什么」。

## 4. 提交前与阶段签收必跑门禁
- **一键本地总验**：`pnpm verify`（顺序执行 `pnpm lint` → `pnpm typecheck` → `pnpm check:deadcode`（`knip`）→ `pnpm test`（含 7 条架构与前端视觉红线、路由巡检、错误码查重与全量单测）→ `pnpm build`）。
- **端到端验证**：`pnpm test:e2e`（全量 API E2E + Playwright 黄金剧本连续两遍 0 失败）；`M6` 收官附带 200 篇笔记轻量冒烟验证（1,000 篇独立压测归 `1.1+`）。
