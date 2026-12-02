# AGENTS.md — cheeses 0.1 施工宪章

## 1. 读前必看（唯一事实源）
- 开工前只读本仓 `docs/` 下的 3+2 份施工底稿（北极星、构建计划、执行步骤 SPEC、架构设计、UI 骨架与视觉规范），冲突时以文档为准。
- 如发现规格内部矛盾或需突破既定设计，严禁静默绕过，必须停手显式汇报。

## 2. 不可突破的 6 条代码铁律
1. **四个唯一入口与 4 关写路径**：读走 `Loader`、身份走 `Identity`、一切正式写（含 `sources.yaml` 自动清退、`relations.yaml` 悬空级联清理、`decisions.yaml`）走 `Command` 4 关单文件原子写、查走 `Query`。
2. **目录隔离与纯内存读模型**：扫描严格排除 `concepts/`、`ontology/` 与隐藏目录；原始文档只读不复制；`0.1` 派生索引采用纯内存 `ReadModelStore`，人工驳回指纹落盘 `ontology/decisions.yaml`。
3. **SSOT 与防覆盖双防线**：上下位唯一存 `relations.yaml`（`BROADER`）；证据唯一内嵌对象 `evidence[]`；保存概念禁传自由正文，`block-patcher` 只替换 `## 要点` 块且先验 `file_sha256`（失配报 `409`）。
4. **0.1 轻量化红线**：零 AI SDK、零外网请求、零 SQLite / chokidar / simple-git / Sigma 提前引入；未上线零兼容层。
5. **前端空间与视觉纪律**：全站仅 3 视图（概念库 / 图谱 / 文档库），基于 Ant Design 6（`antd` + `@ant-design/icons`）全局单源主题（`antd-theme.ts`），`components/shell/` 复用 6 个空间布局基元 + 2 个壳层状态组件（共 8 文件），按钮按 `pending / certified` 严格互斥，遵循 `12/14/18px` 三档字号、统一 `[↗ Obsidian]` 跳转、0 中点、0 左侧彩条。
6. **脱敏与真机验收**：测试强制钉入 `os.tmpdir()`，零绝对路径/真实笔记泄漏；前端与 E2E 交付须启动隔离实例真机截图核验并列出未验项。

## 3. 提交前必跑
- `pnpm typecheck`（`tsc --noEmit`）
- `pnpm lint`（`biome check`）
- `pnpm test`（Vitest 单测 + 接口契约测试）
- `pnpm test:e2e`（6 条黄金剧本端到端验证：API E2E 8 项 + Playwright 浏览器 E2E 4 项）
