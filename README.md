# Cheeses

**本地 Markdown 笔记的可溯源记忆层：人可秒搜原句行号，AI 助手（MCP）精准取证，原文件零改动。**

- **原文永久只读**：直接扫描你现有的 Markdown / Obsidian 目录，绝不改写任何 `.md` 文件，索引与向量缓存全部收敛在可随时重建的 `.cheeses/` 目录。
- **两阶渐进，零门槛上手**：
  1. **一阶即开即用**：不需要整理目录、不需要写 `[[双链]]`、也不需要配置任何大模型，3 分钟内完成全文/原段秒搜与行号回源，30 秒接入 Claude Code / Cursor 等 MCP 助手。
  2. **二阶按需沉淀**：在搜索结果里随时把高频结论一键「存为概念」，逐步长出带原文锚点与漂移保鲜的概念库与关系图谱；需要语义搜索时，一键探测本机 Ollama / LM Studio 即可开启。
- **默认保守、边界清晰**：本机回环默认免登录，跨设备/团队部署支持显式账号认证与协同审批；对外开放给 AI 助手的目录默认全关（Fail-Closed），隐私排除目录全链路隐藏。

---

## 界面一览

### 1. 首次启动欢迎页（支持自有目录或内置只读示例笔记）
![Cheeses 欢迎页与实时行号校样](docs/images/welcome-proof.png)

### 2. 搜索首屏（状态条、自动示例词与一键直达 MCP / 模型引导）
![Cheeses 搜索首屏](docs/images/search-home.png)

### 3. 设置 → AI 助手（MCP）30 秒 3 步首连
![Cheeses MCP 三步首连](docs/images/mcp-3step.png)

---

## 3 分钟快速开始

### 环境要求

- **Node.js ≥ 22** 与仓库锁定的 **pnpm**（可通过 `corepack enable` 启用）

### macOS / Linux 一键启动

```bash
./scripts/start.sh                  # 无参启动：自动打开浏览器进入欢迎页（可直接选目录或先用示例笔记体验）
./scripts/start.sh ~/Notes/MyVault  # 或直接指定本地 Markdown 笔记目录
```

- 常用选项：`--no-open`（或环境变量 `CHEESES_NO_OPEN=1`）关闭自动开浏览器；`--dev` 进入开发热重载模式。

### Windows 10/11 一键启动

- 双击 `scripts\start-windows.cmd`（自动检测构建并启动单端口服务打开浏览器；未配置目录时直接进入欢迎页选目录或体验示例笔记）；
- 或在 PowerShell 指定目录：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-windows.ps1 -LibraryDir "D:\Notes\我的知识库"
```

> 知识库目录请放在本机原生盘符目录（支持中文与空格路径；不支持 WSL 跨文件系统或 `\\server\share` UNC 网络共享路径）。

---

## 30 秒接入 AI 助手（MCP）

不需要先建立概念或知识域，打开 **设置 → AI 助手（MCP）**，在默认「快速接入」页签按 3 步完成：

1. **选择开放目录**：开启开关并勾选允许 AI 助手读取的目录保存（隐私保护中排除的目录自动禁用且永久隐藏）。
2. **生成访问令牌**：输入客户端名称（例如 `Claude Code`），点击「生成令牌」，在一次性弹窗中直接复制嵌入令牌的 `claude mcp add` 命令或 `.mcp.json` 配置（关闭弹窗即销毁明文，不落盘不入日志）。
3. **测试查询效果**：在下方深色测试卡直接输入问题运行，即可预览 AI 助手经 `search_memory` 拿到的带文件路径与行号的原文证据卡。

- Cheeses 向外部 MCP 客户端暴露严格只读的 **10 个只读工具**（含 `search_memory`、`search_passages`、`get_passage_context` 与概念/证据工具），支持 `Streamable HTTP (/mcp)` 与 `Stdio` 双传输；零概念用户签发的纯目录令牌对概念工具严格返回 0 概念，仅放行已开放目录原段。

---

## 可选：开启本机语义搜索与按需摘要

不配置任何 AI 模型即可正常使用全文/编号精准搜索、划段存为概念与待确认首句兜底。如需语义补全或按需一句话摘要：

1. 在本机安装并运行 [Ollama](https://ollama.com/)（默认 `127.0.0.1:11434`）或 [LM Studio](https://lmstudio.ai/)（默认 `127.0.0.1:1234`）；
2. 打开 **设置 → 模型与索引**，顶部的 **「本地已安装模型」** 仅探测本机回环端口（零外发、不自动下载模型），点 **「一键填入」** 并保存即可开启增量向量索引；
3. 若尚未下载向量模型，可直接在终端执行 `ollama pull bge-m3`，或手动填写任意 OpenAI 兼容接口地址。

---

## 安全与部署说明

- **本机免登录仅限回环非代理**：仅当监听 `127.0.0.1` / `localhost`、未显式设置 `CHEESES_AUTH_MODE=required` 且 `CHEESES_TRUST_PROXY` 不为 `true` 时默认免登录，同时强制校验回环 `Host` / `Origin` 并拦截代理转发头。
- **团队或反向代理部署**：请显式设置 `CHEESES_AUTH_MODE=required`、`CHEESES_LIBRARY_DIR`（完整变量清单见 `.env.example`，零真实值）；协作待办与账号组织面板将在 `required` 模式下自动启用。
- **原文件零改动**：所有派生索引（`.cheeses/index.sqlite`）、向量与摘要缓存（`.cheeses/vectors.sqlite`）及协作数据（`.cheeses/collab.sqlite`）均与原始 Markdown 分离，`.cheeses/local-security.json` 仅存本机权限配置且永不进入常规备份。

---

## 开发者常用命令与排障

```bash
pnpm install    # 安装依赖并构建 @cheeses/shared
pnpm dev        # 启动开发态前后端（后端默认 http://127.0.0.1:3100）
pnpm verify     # 全量门禁：check:reuse + biome + tsc + knip + build + 全部单测
pnpm test:e2e   # 隔离端到端验收：API E2E + MCP 双协议 + 切库 + Playwright 浏览器套件
```

- **Windows 常见排障**：
  - 若 `better-sqlite3` 原生编译失败，请确认使用 Node.js ≥ 22 LTS 对应架构版本后重新 `pnpm install`。
  - Windows 下 `.cheeses\local-security.json` 依赖用户目录 ACL 保护，请勿将知识库放在公共可写目录。
  - 若开发模式 `concurrently + tsx watch` 未监听 3100，可改用双终端分别运行 `pnpm dev:server` 与 `pnpm dev:web`。
- 完整架构与模块边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
