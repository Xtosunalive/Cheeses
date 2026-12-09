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
