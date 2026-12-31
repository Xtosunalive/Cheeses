# AGENTS.md — cheeses 施工宪章与顺序路由（≤ 100 行）

> **优先级**：本文件 > 仓内其他说明文档。精确字段/接口以 `packages/shared/src/` 为真身，表结构以 `*schema.ts` 为真身，视觉主题以 `apps/web/src/lib/antd-theme.ts` 与 `docs/UI-CHECKLIST.md` 为真身。

---

## 1. 单仓文档路由（只维护 3 份核心文档 + 检查单）
- **`docs/releases/vX.Y.md`**（≤ 150 行，旧版永久冻结只读）：**中大特性**当期范围、不做清单与验收单（每行必绑定自动化测试或标「人工」；小改/补丁不建切片，以 GitHub Issue 为准）。
- **`docs/contracts/{01,06,07,12}.md`**（公共正文加单项需求 ≤ 80 KiB，按需求逐项读取）：精简语义边界与重大 ADR（仅存储/安全/依赖/范围变化入 ADR；**文案/间距/普通 bugfix 绝不回抄 `07/12`**）。
- **`docs/UI-CHECKLIST.md`**：24 条界面硬检查单（新页面预览、施工与评审必查）。
- **`docs/ARCHITECTURE.md`**：大版本架构总览（轨道 A W0 与确认包架构图对齐，W5 收官合入 `main` 前回填定版拓扑）；**`docs/archive/`**：永久只读历史归档。

---

## 2. 单仓闭环、自动发版与并发纪律
- **唯一事实源**。执行状态只认 origin/main 上的 `docs/releases/vX.Y.md` 与 GitHub 的 PR/CI。D 仓手填字段（控制塔治理阶段、治理分支等）只做展示，不参与选择分支或工作树。本地主目录必须与 origin/main 同一提交且工作树干净，`node scripts/workflow.mjs --json` 的 `in_sync` 为 false 时恢复结果不可信；同仓其他工作树由恢复入口列出，发现未交付脏树时先接续授权，不把主目录干净当成全局交付。
1. **两档路径**。普通补丁按 Issue → 分支 → PR → CI → 人工合并，沿用原单验收。中大特性读 `docs/DERIVATION-TRACE.md`，从 00 章程、01 需求、02 领域、02.5 交互、03 流程推到 04 架构、05 职责、06 存储和 07 接口。轨道 A 说明变化，B 引用蓝图和沿用层。01 写用户场景、预期及异常，07 写交互入口、动作和反馈，06 与 12 按影响更新。切片只登记增量、标识及验证任务。产品范围由用户确认，执行状态由工作包和 PR/CI 承载。治理演练停在 W1 前。
2. **设计先行**。按 [推导说明](docs/DERIVATION-TRACE.md#设计审查与换版) 查 01→07→确认包的引用，独立复核遗漏、复用和语义，经负责人验收设计后才可制图。确认包只导读，历史版本按需追溯。
   **样稿闸门与预览签收**。用真实组件加占位数据搭样稿，发浅/深双主题截图。规格 `preview.required=true` 且未签收时，必须在 `reuse-check.confirmations` 登记 `docs/reviews/vX.Y-确认包.md`，blocker 中出现「本人」「用户」「确认」「签收」任一词时同样必须登记。确认包含六个基础二级标题：这一版解决什么、交付的能力、你会在哪里看到、预览元素对照、你需要判断的内容、流程位置，每个标题下都要有正文；**轨道 A 另须新增两节并先过门禁才允许开样稿分支**：① `## 技术架构与数据流`（≥3 个非空 `mermaid` 块：系统与存储拓扑图、核心数据流与权限时序图、Wave 依赖与清旧切面图）；② `## 外部事实与假设核验`（4 列表：`核验项 | 当前结论 | 证据等级 | 兜底与可配置策略`，证据等级限 `已实测` / `官方文档` / `待测 unknown`，`unknown` 项须在 W0 调研/Spike 或外部可配置化）；轨道 A 切片 Wave 表另须含「体量与模型分层」列（估算体量、串并行边界与模型档位）。以上均由 `check-reuse` 机器校验。预览签收只认规格里核对通过的 `preview.signed`，门禁在本地或 origin 找到 `preview/vX.Y-approved`（版本取规格文件名）且指向 `signed` 才算已签收，标签缺失或指向别的提交即拦截，只有标签没有 `signed` 不算签收。样稿在 `codex/vX.Y-preview` 分支用真实组件搭，X.Y 须与活跃规格一致，且规格 `preview.required=true`、未签收。**发图给用户前必过「无背景独立文案审稿」**：拍完 `-v1` 截图后**严禁直接发用户或仅靠施工窗自查**，须先派 1 个**不读脑暴草案/方案文档的全新只读子代理**（只看截图与 `vX.Y-demo/*.tsx`），强制挑出三类问题并清零重拍 `-v2`：① 脱离本项目背景普通人看不懂的自造词/比喻词（如「保鲜」「试查」「漂移」「存档摘录」「落盘」等，一律替换为软件行业通用术语，内部规划代号另由 `ui-hygiene.test.ts` 硬拦）；② 结构已自明的重复解释句；③ 不帮助用户做下一步决策的提示信息（含「XX示意」类设计稿注释）。每次重拍截图文件名须递增 `-v1 / -v2 / -v3` 后缀防预览缓存。该分支走 preview 路线，可改动和新增 `apps/web/src`，新表、新 Schema、`apps/server/src` 与 `packages/*/src` 仍拦截，它的 PR 在 CI 一律判为不可合入 main。**样稿改后同步与签收**：凡样稿经审稿或用户反馈改了术语、文案、元素增删或交互，**须在打 `preview/vX.Y-approved` 标签前，先在样稿分支同步更新 `docs/contracts/07-交互动作与接口视觉.md` 与 `docs/reviews/vX.Y-确认包.md` 并提交**，再于该提交打并推送 `preview/vX.Y-approved`；随后另开规格 PR 同步带入同一版 `07`/确认包、把 `preview` 写成 `{"required":true,"tag":"preview/vX.Y-approved","signed":"<标签指向的样稿提交>"}`、删掉预览 blocker 并单独合入 main（由 `compareSigned` 机器锁死样稿与 `07` 一致）。未签收时其他分支、任何路线（含补丁路线）都不能 ready、不能 W1、不能改 `apps/web/src`。新增页面组件（`apps/web/src/features` 下以 View/Panel/Page/Overview/Modal 结尾的新 `.tsx`）须有活跃规格且预览已签收，由 `check-reuse` 判定，CI 与 `.githooks/pre-push` 共用这一判定，门禁运行失败时 pre-push 直接拦截。历史标签不改不删。
3. **契约先落代码 → 实现 → 机器守卫**：Wave 1 先改 `packages/shared/src/` 与 `*schema.ts` 跑绿 `tsc`；Wave 2 实现并跑绿 `pnpm verify`（含 `Rule 1–9`、`docs-hygiene`、`knip`、`biome`、`build`）；验收轮不重设计，新想法一律挂账 `后续` Issue。
4. **终验、只读复核与自动发版**：涉及 UI 改动且 `pnpm verify` 绿灯后，合并或发版前须主动提供隔离本地实例入口供用户 2 分钟真机快检；代码/行为变更跑隔离 `pnpm test:e2e` 双跑（按需复跑 ARE）→ **独立只读复核前置到 Squash 合入前**（Open/Draft PR → 全新只读 `Agent-Reviewer` 按「`1. 必改硬伤｜2. 超出范围·挂后续｜3. 已过滤`」3 栏直接返回意见供人裁决，**不改代码、不直接写 GitHub 评论，由唯一施工窗按裁决回填至对应 PR 或 Issue 评论** → 复核清零 → 合入）；轨道 A 上下游强依赖 Wave，前序必改未清零不开下一 Wave；开 PR 优先走 `pnpm pr:open` 自动套模板并核归属，工具只创建 Draft、默认干跑、显式 `--execute` 才写 GitHub，正式化在 GitHub 或交付闸门上处理 → 用户在 GitHub 统一用 **Squash 合并** PR。PR 标题遵循 Conventional Commits（`fix:` 升补丁、`feat:` 升次版本、`chore:/docs:/test:` 不发版），由 `release-please` 自动维护 `package.json`、`CHANGELOG.md`、Git Tag 与 GitHub Release。
- **单写会话原则**：一个里程碑同一时间只开 1 个施工会话 + 1 个只读评审会话；并行改动不同分支必须用独立 `git worktree`。
- **裁决与看板纪律**：改产品语义/安全边界/阶段范围/新依赖必须先请示用户；**严禁 `gh issue close`、关闭 Milestone 或在 commit 写 `fixes/closes/resolves #N`**（只写 `#N`）；零本机绝对路径、零密钥、零真实笔记内容。
- **里程碑归属**。版本工作包 Issue 带「工作包」标签与完整 `[vX.Y][M数字][W数字]` 题头（只有 `[vX.Y]` 前缀的普通问题单不算），并归属到题名以当版开头的开放里程碑（如 `3.7`，可选 v；`3.7.1`/`3.70` 不算）。登记后用 `node scripts/check-reuse.mjs --issue <编号>` 独立只读核验。关联 PR 后，CI `quality` 与 `workflow.mjs` 恢复按 `scripts/reuse/attribution.mjs` 强制同一规则：产品施工 PR、或关联工作包的任何 PR（含 fix/docs）都必须与工作包同归该开放里程碑，工作包与 PR 同号；缺失、错版、已关、查询失败、歧义及关联单格式有误即拦截，空模板占位放行治理。普通补丁（未关联工作包）、内部治理、样稿与 main push 不核对。只改 Issue 归属不会触发 PR 的新 CI 事件，也不能只重跑旧事件；合并前须本地实时运行 `node scripts/workflow.mjs` 复查归属。

---

## 3. 七条不可突破的代码铁律
1. **四个唯一入口**：读走 `Loader`、身份走 `Identity`、正式写走 `CommandService.runExclusive` 串行队列、查走 `Query`；绝不改写原始 `.md`。
2. **SSOT 与双区保护**：关系唯一存 `relations.yaml`，概念主键为不可变 UUID，Web 保存概念只做区块级替换（`block-patcher`）。
3. **物理模块化与守卫**：业务文件 ≤ 400 行、薄路由 ≤ 200 行；模块禁深导私有文件；路由禁直引存储；`architecture-boundaries.test.ts` 与 `docs-hygiene.test.ts` 全绿。
4. **原生组件与 UI 硬红线**：优先 AntD 6 原生组件 + `antd-theme.ts` 单源主题 + `lucide-react` 图标；严格遵守 `docs/UI-CHECKLIST.md`（零彩底状态 Tag、通用动词纯图标、零解释性废话）。
5. **零兼容层、范围守界与成熟方案优先**：废弃接口/样式/依赖整链删净；严格按当期 Issue / Spec（或 `vX.Y.md`）边界施工；涉及图表/图谱、AST 解析、长列表、复杂交互、监控/持久化等通用复杂能力，按「仓内已有 → 宿主/平台原生（AntD 6 / Node 22 / 浏览器标准）→ 成熟轻量库（核体积、三平台零原生编译摩擦、禁 AGPL-3.0）→ 自研」评估（≤100 行无外部协议耦合的业务纯函数优先自研），自研通用轮子须说明理由与限制，新增依赖先请示用户并入 ADR。
6. **测试隔离与五态实证分级**：全部测试跑在 `os.tmpdir()` 与隔离端口；Wave 验证卡与 PR 证据统一使用五态词（`设计基线` / `已写盘` / `已单测` / `运行时已验证` / `待验证`），严禁将「已单测」混报为「运行时已验证」，交付必附「本次未验什么」。
7. **契约冲突即停**：发现与活契约或已签收 ADR 冲突，立即停手汇报。

---

## 4. 开工前 4 问、黄金样例与改动→必测速查
- **从一个入口恢复**。在目标工作树运行 `node scripts/workflow.mjs`，核对当前分支、提交、规格、阻塞、`in_sync` 及远端证据。已登记产品任务从原单定位工作分支，治理从治理 PR 进入。负责人派发独立复核并接回结论。缺证、工作树与远端不一致或契约冲突时停止放行。
- **开工前**。由 `docs/capability-catalog.json` 生成既有能力对照，版本规格只保留 `derivation-check` 和 `reuse-check`。`pnpm check:reuse` 验证结构和改动。推导来源可写 `D:<D 根目录内相对路径>@sha256:<64 位小写十六进制>`，设了 `D_ROOT` 时按 D 仓 origin/main 上已提交的内容核对哈希，D 来源须先提交并推送到 D 的 main。中大特性另跑 `D_ROOT=<D 根目录> node scripts/check-reuse.mjs --spec docs/releases/vX.Y.md --base origin/main --ready`，未设 `D_ROOT` 时 D 来源记为未核验，`--ready` 失败。之后再核对用户批准、任务登记和未决裁决。CI 只检查 D 来源格式，单凭 CI 通过不能进入 W1。
- **动键盘前 4 问提纲（≤10 行，用户点头再写业务代码）**：交规划前先跑 `pnpm preflight <files>` 查路径存在性与 320/150 高水位；① 改哪些文件（近 380 行或串多阶段者先拆后加，新增核心逻辑拆 `*-pure.ts` 配无库纯单测）；② 照哪个黄金样例写、Wave 1 先动哪些契约（缓存/权限修复先核对 `06` 精确触发清单不顺手写宽）；③ 明确不改什么；④ 补哪几条测试（每个 Wave 至少 1 条**真入口冒烟**：后端真装配回调 / 真实 `mcp-stdio` 子进程对比 / 前端先核后端真实响应字段）。派工与复核附 `docs/AGENT-DISPATCH-CHECKLIST.md`；重 CPU 门禁串行执行。
- **黄金样例指针（照结构写，不凭空发明）**：
  - 后端域门面：`apps/server/src/domains/passages/index.ts` ｜ 薄路由：`apps/server/src/routes/passages.ts`
  - MCP 只读工具：`apps/server/src/domains/mcp/tool-registry.ts` ｜ 前端视图：`apps/web/src/features/search/SearchWorkbenchView.tsx`
- **改动目录 → 必补测试速查**：
  - `packages/shared/src/` 或 `*schema.ts`：先跑 `tsc`，改表必补旧库无损升级测试
  - `apps/server/src/routes/`：必过 `apps/server/test/core/routes-audit.test.ts`（Rule 9 鉴权审计）+ API E2E
  - `apps/web/src/features/`：必过 `apps/server/test/core/ui-hygiene.test.ts` + 浅/深双主题截图核验
  - `apps/server/src/domains/mcp/`：必跑 `tests/eval/mcp-adversarial.test.ts`
  - `.githooks/` 或 `docs/contracts/`：必跑 `apps/server/test/core/docs-hygiene.test.ts`
- **持续检查**。受影响的能力、真实入口、不变量与回归证据在同一 PR 更新。合并、退役或排除需有依据并经独立复核。由 `quality` 执行复用校验与接手测试。CI 的复用校验按 PR 标题定路线，push 与手动重跑按 HEAD 提交标题，改标题会重跑。`fix:`、`chore(deps):`、`build(deps):`、`chore(main): release` 以 `REUSE_PATCH=1` 走补丁路线，可改既有受保护文件。其余标题按切片改动走 spec 或 check。分支名为 `codex/vX.Y-preview` 时不看标题，走 preview 路线。存在 preflight 或有 blockers 的切片时，check 路线不能改 `apps/*/src` 与 `packages/*/src`，补丁路线不能在其中新增文件。spec 路线只有在基线 main 上该切片已是 ready 且无 blockers 时才放行产品代码，开工授权须先单独合入。新表、新共享 Schema、新文档 ID、新 watcher 与未归属能力目录的产品文件在任何路线都会被拦。产品施工或关联工作包的 PR 另按 `scripts/reuse/attribution.mjs` 核对里程碑归属，合并前重验。
- **残余风险**。门禁无法判断补丁路线里的改动是修复还是新功能。CI 摘要列出本次触及的受保护能力，合并前由人核对。门禁也只能确认 ready 已落在 main，授权是否经用户批准由合并人负责。

---

## 5. 提交前门禁与《独立复核卡》必查 6 项
- **本地必跑**：代码/配置/行为变更必跑 `pnpm verify` + 隔离 `pnpm test:e2e`（双跑 0 失败）；纯文档变更（`docs/**`、`*.md`、`.env.example`）跑 `pnpm verify` 并在 PR「本次未验什么」写明跳过 E2E（与 `ci.yml` 的 `docs_only` 一致）。PR 须按 `.github/pull_request_template.md` 填齐证据；改 `apps/web/src` 时可用 `pnpm screenshots:theme` 实拍浅/深 + 1024px 截图。严格区分「施工窗自检」与「外部独立复核（需附对应 PR 或 Issue 复核评论链接）」，未附外部复核链接不得在 PR 宣称「独立复核 0 必改」。
- **`Agent-Reviewer`（全新只读上下文）必查 6 项**：① 写动作三问闭环（物明确 / 状态合法 / 失败零副作用）；② 架构与隔离不变量；③ 对照 `docs/UI-CHECKLIST.md` 核验浅/深双主题截图（必查零内部代号、零重复解释文案、零无决策价值提示，且文案与签收样稿及 `07` 一致）；④ 范围纯净与零兼容层；⑤ 实证分级与「本次未验什么」；⑥ 脱敏与看板纪律。
