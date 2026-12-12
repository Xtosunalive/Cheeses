# cheeses

本地优先的个人知识工作台：把你的本地笔记库（Obsidian 形态 Markdown 目录）变成一张可检索、可治理的概念与关系图谱——原生 `.md`/`relations.yaml` 永为真身，派生索引（SQLite）可随时重建，全部数据留在本机。

## 环境要求

- Node.js ≥ 22 与仓库锁定的 pnpm（`packageManager` 字段）
- 一个本地知识库目录（存在且可读写的普通目录）

## 快速开始（全新克隆）

```bash
pnpm install    # 安装依赖，并自动构建 @cheeses/shared（postinstall），使源码态子进程可解析
pnpm dev        # 同时启动后端（tsx watch，默认 http://127.0.0.1:3100）与前端（Vite）
pnpm verify     # 质量门禁全链：lint + typecheck + 死代码检查 + 构建 + 全部单测
pnpm test:e2e   # 隔离端到端验收：先重建 shared，再跑 API E2E、MCP 协议与 Playwright 套件
```

说明：

- 后端启动强制要求环境变量 `CHEESES_LIBRARY_DIR` 指向你的知识库目录（缺省即拒绝启动，fail-closed）；变量可经启动命令工作目录下的 `.env` 提供，完整变量清单见根目录 `.env.example`（零真实值）。
- `pnpm dev` 走 `development` 导出条件直消费 workspace 包源码；测试与产物运行态则消费构建产物，`pnpm install` / `pnpm test` / `pnpm test:e2e` 均会自动重建，杜绝陈旧 dist。
- 所有测试与 E2E 全部运行在系统临时目录与隔离端口上，绝不触碰真实笔记目录。

## Windows 10/11 本机启动与排障

- **环境要求**：Windows 10/11 + Node.js ≥ 22 + pnpm（可通过 `corepack enable` 启用）；知识库目录须位于**本机原生盘符目录**（例如 `D:\Notes\MyVault`，支持中文与空格路径；不支持 WSL 跨文件系统与 `\\server\share` UNC 网络共享路径）。
- **一键启动**：
  - 双击 `scripts\start-windows.cmd`（按提示输入知识库目录，或在 `.env` 中预设 `CHEESES_LIBRARY_DIR`；默认先构建再启动产物版服务端与前端预览）；
  - 或在 PowerShell 中指定目录：`powershell -ExecutionPolicy Bypass -File scripts\start-windows.ps1 -LibraryDir "D:\Notes\我的知识库"`（默认走产物模式，兼容 `-Prod` 参数；若需开发热重载可加 `-Dev`，若遇 `concurrently + tsx watch` 未监听 3100 可改用双终端分别运行 `pnpm dev:server` 与 `pnpm dev:web`）。
- **常见排障**：
  - 若 `better-sqlite3` 原生模块在安装时编译失败，请确认已安装 Node.js ≥ 22 LTS 对应架构版本并重新执行 `pnpm install`。
  - Windows 下 `.cheeses\local-security.json` 依赖本机用户目录 ACL 保护（无 POSIX `0600` 位，见 `ADR-108`），请勿将知识库放在公共可写目录。
  - 若系统自带换行符为 CRLF，仓库已通过 `.gitattributes` 锁定钩子与脚本为 LF；原始 Markdown 笔记无论 LF 或 CRLF 均可正常扫描与行号下钻。
