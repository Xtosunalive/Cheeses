# AGENTS.md — cheeses 施工宪章与顺序路由（≤ 100 行）

> **优先级**：本文件 > 仓内其他说明文档。精确字段/接口以 `packages/shared/src/` 为真身，表结构以 `*schema.ts` 为真身，视觉主题以 `apps/web/src/lib/antd-theme.ts` 与 `docs/UI-CHECKLIST.md` 为真身。

---

## 1. 单仓文档路由（只维护 3 份核心文档 + 检查单）
- **`docs/releases/vX.Y.md`**（≤ 150 行，旧版永久冻结只读）：**中大特性**当期范围、不做清单与验收单（每行必绑定自动化测试或标「人工」；小改/补丁不建切片，以 GitHub Issue 为准）。
- **`docs/contracts/{01,06,07,12}.md`**（合计 ≤ 80KB）：精简语义边界与重大 ADR（仅存储/安全/依赖/范围变化入 ADR；**文案/间距/普通 bugfix 绝不回抄 `07/12`**）。
- **`docs/UI-CHECKLIST.md`**：24 条界面硬检查单（新页面预览、施工与评审必查）。
- **`docs/ARCHITECTURE.md`**：大版本架构总览（仅架构大版更新）；**`docs/archive/`**：永久只读历史归档。

---

## 2. 单仓闭环、自动发版与并发纪律
1. **两档路径（先定边界再写代码）**：**小改/补丁**直接走 `Issue（目标+不做项）→ 分支 + PR → CI 全绿 → 人工 Merge`（不建切片、不回写 D 仓）；**中大特性**先落 1 页 Spec（放在 `docs/releases/vX.Y.md` 或对应 Issue/PR 正文，写清目标/影响/不做项/拆分 PR），用户明确回复确认后再开工拆小 PR。
2. **样稿闸门（仅新增页面时）**：先用真实组件 + 占位数据搭样稿并发浅/深双主题截图；用户回「过」后，本地在当前分支提交打 `preview/<任务>-approved` 标签（`.githooks/pre-push` 只认本分支新提交标签，历史旧标签无效），PR 贴 `preview-approved` 标签（CI `quality` 硬拦）。
3. **契约先落代码 → 实现 → 机器守卫**：Wave 1 先改 `packages/shared/src/` 与 `*schema.ts` 跑绿 `tsc`；Wave 2 实现并跑绿 `pnpm verify`（含 `Rule 1–9`、`docs-hygiene`、`knip`、`biome`、`build`）；验收轮不重设计，新想法一律挂账 `后续` Issue。
4. **终验、只读复核与自动发版**：代码/行为变更跑隔离 `pnpm test:e2e` 双跑（按需复跑 ARE）→ 全新只读 `Agent-Reviewer` 按「`1. 必改硬伤｜2. 超出范围·挂后续｜3. 已过滤`」3 栏直接返回意见供人裁决（**不改代码、不直接写 GitHub 评论，由唯一施工窗按裁决回填至对应 PR / Issue 评论**）→ 用户在 GitHub 统一用 **Squash 合并** PR。PR 标题遵循 Conventional Commits（`fix:` 升补丁、`feat:` 升次版本、`chore:/docs:/test:` 不发版），由 `release-please` 自动维护 `package.json`、`CHANGELOG.md`、Git Tag 与 GitHub Release。
- **单写会话原则**：一个里程碑同一时间只开 1 个施工会话 + 1 个只读评审会话；并行改动不同分支必须用独立 `git worktree`。
- **裁决与看板纪律**：改产品语义/安全边界/阶段范围/新依赖必须先请示用户；**严禁 `gh issue close`、关闭 Milestone 或在 commit 写 `fixes/closes/resolves #N`**（只写 `#N`）；零本机绝对路径、零密钥、零真实笔记内容。

---

## 3. 七条不可突破的代码铁律
1. **四个唯一入口**：读走 `Loader`、身份走 `Identity`、正式写走 `CommandService.runExclusive` 串行队列、查走 `Query`；绝不改写原始 `.md`。
2. **SSOT 与双区保护**：关系唯一存 `relations.yaml`，概念主键为不可变 UUID，Web 保存概念只做区块级替换（`block-patcher`）。
3. **物理模块化与守卫**：业务文件 ≤ 400 行、薄路由 ≤ 200 行；模块禁深导私有文件；路由禁直引存储；`architecture-boundaries.test.ts` 与 `docs-hygiene.test.ts` 全绿。
4. **原生组件与 UI 硬红线**：优先 AntD 6 原生组件 + `antd-theme.ts` 单源主题 + `lucide-react` 图标；严格遵守 `docs/UI-CHECKLIST.md`（零彩底状态 Tag、通用动词纯图标、零解释性废话）。
5. **零兼容层与范围守界**：废弃接口/样式/依赖整链删净；严格按当期 Issue / Spec（或 `vX.Y.md`）边界施工。
6. **测试隔离与实证分级**：全部测试跑在 `os.tmpdir()` 与隔离端口；严禁单测冒充 E2E，交付必附「本次未验什么」。
7. **契约冲突即停**：发现与活契约或已签收 ADR 冲突，立即停手汇报。

---

## 4. 开工前 4 问、黄金样例与改动→必测速查
- **动键盘前 4 问提纲（≤10 行，用户点头再写业务代码）**：① 改哪些文件（近 380 行或串多阶段者先拆后加）；② 照哪个黄金样例写、Wave 1 先动哪些契约；③ 明确不改什么；④ 补哪几条测试。
- **黄金样例指针（照结构写，不凭空发明）**：
  - 后端域门面：`apps/server/src/domains/passages/index.ts` ｜ 薄路由：`apps/server/src/routes/passages.ts`
  - MCP 只读工具：`apps/server/src/domains/mcp/tool-registry.ts` ｜ 前端视图：`apps/web/src/features/search/SearchWorkbenchView.tsx`
- **改动目录 → 必补测试速查**：
  - `packages/shared/src/` 或 `*schema.ts`：先跑 `tsc`，改表必补旧库无损升级测试
  - `apps/server/src/routes/`：必过 `apps/server/test/core/routes-audit.test.ts`（Rule 9 鉴权审计）+ API E2E
  - `apps/web/src/features/`：必过 `apps/server/test/core/ui-hygiene.test.ts` + 浅/深双主题截图核验
  - `apps/server/src/domains/mcp/`：必跑 `tests/eval/mcp-adversarial.test.ts`
  - `.githooks/` 或 `docs/contracts/`：必跑 `apps/server/test/core/docs-hygiene.test.ts`

---

## 5. 提交前门禁与《独立复核卡》必查 6 项
- **本地必跑**：代码/配置/行为变更必跑 `pnpm verify` + 隔离 `pnpm test:e2e`（双跑 0 失败）；纯文档变更（`docs/**`、`*.md`、`.env.example`）跑 `pnpm verify` 并在 PR「本次未验什么」写明跳过 E2E（与 `ci.yml` 的 `docs_only` 一致）。PR 须按 `.github/pull_request_template.md` 填齐证据。
- **`Agent-Reviewer`（全新只读上下文）必查 6 项**：① 写动作三问闭环（物明确 / 状态合法 / 失败零副作用）；② 架构与隔离不变量；③ 对照 `docs/UI-CHECKLIST.md` 核验浅/深双主题截图；④ 范围纯净与零兼容层；⑤ 实证分级与「本次未验什么」；⑥ 脱敏与看板纪律。
