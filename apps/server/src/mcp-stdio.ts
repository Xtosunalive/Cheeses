/**
 * M10 本机 MCP stdio 独立只读入口（契约 07 §2.3 / AC-R10-01 / ADR-053 / ADR-059）：
 * - 协议帧走 stdout，本入口与全部引导路径对 stdout 零写入；任何说明/错误一律 stderr；
 * - fail-closed：缺 `CHEESES_LIBRARY_DIR` 拒绝启动；env `CHEESES_MCP_BEARER_TOKEN`
 *   已设置时必须与本机安全文件令牌一致（启动与每次工具调用实时复核，重置令牌后立即失效）；
 * - 物理零真身写权：不导 `createApp` / `CommandService`，启动与保鲜只经
 *   `loadReadOnlySnapshotFromDisk()` 纯只读装载磁盘快照（不写 `sources.yaml / relations.yaml`，
 *   不与主 Web 服务争抢 `.cheeses/index.sqlite` 重建锁）；
 * - 跨进程保鲜：每次工具调用前按磁盘轻量 mtime/size 指纹检测真身与源笔记变动，Web 端撤回
 *   域授权、删改概念或文档漂移立即同步，杜绝长连接陈旧脏读。
 */

// stdout 零噪声第一保证（P1-2 加固）：任何模块加载前无条件锁静默日志——pino 默认
// 出口是 stdout 且 `resolveLogLevel()` 优先读外部变量；若仅 `??=` 兜底，用户 shell/
// `.env` 导出的 `CHEESES_LOG_LEVEL=debug` 会让日志行污染 stdout JSON-RPC 协议帧、
// 击穿 stdio 客户端连接。stdio 模式日志级别不对外开放（诊断需求走 stderr 侧自有输出）。
process.env.CHEESES_LOG_LEVEL = "silent";

import fs from "node:fs";
import path from "node:path";
import type { SqliteFtsReadModelStore } from "./core/sqlite-store.js";

function statStamp(absPath: string): string {
  try {
    const st = fs.statSync(absPath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

/** 轻量跨进程保鲜指纹：覆盖真身账本、概念目录、已登记源文档与安全文件（无变动 <1ms）。 */
function computeDiskFreshnessStamp(libraryRealDir: string, store: SqliteFtsReadModelStore): string {
  const parts: string[] = [
    statStamp(path.join(libraryRealDir, "ontology/ontology.yaml")),
    statStamp(path.join(libraryRealDir, "ontology/relations.yaml")),
    statStamp(path.join(libraryRealDir, "ontology/sources.yaml")),
    statStamp(path.join(libraryRealDir, "ontology/decisions.yaml")),
    statStamp(path.join(libraryRealDir, ".cheeses/local-security.json")),
  ];
  const conceptsDir = path.join(libraryRealDir, "concepts");
  try {
    const entries = fs.readdirSync(conceptsDir).sort();
    parts.push(`concepts:${entries.length}`);
    for (const entry of entries) {
      if (entry.endsWith(".md")) {
        parts.push(`${entry}=${statStamp(path.join(conceptsDir, entry))}`);
      }
    }
  } catch {
    parts.push("concepts:missing");
  }
  for (const runtimeDoc of store.documentsById.values()) {
    const rel = runtimeDoc.document.relative_path;
    parts.push(`doc:${rel}=${statStamp(path.join(libraryRealDir, rel))}`);
  }
  return parts.join("|");
}

async function main(): Promise<void> {
  const { loadDotEnv, loadServerConfig } = await import("./boot/config.js");
  const { CheesesError } = await import("@cheeses/shared");
  const { LocalSecurityManager } = await import("./core/local-security.js");
  const { SqliteFtsReadModelStore } = await import("./core/sqlite-store.js");
  const { createOntologyProjectionEnricher } = await import("./domains/ontology/index.js");
  const { McpService } = await import("./domains/mcp/index.js");

  loadDotEnv();
  let config: ReturnType<typeof loadServerConfig>;
  try {
    config = loadServerConfig();
  } catch (err) {
    if (err instanceof CheesesError) {
      process.stderr.write(`[cheeses-mcp] 启动失败（${err.code}）：${err.message}\n`);
      if (err.remediation) {
        process.stderr.write(`[cheeses-mcp] 修复建议：${err.remediation}\n`);
      }
    } else {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[cheeses-mcp] 启动失败：${message}\n`);
    }
    process.exit(1);
  }

  const localSecurity = new LocalSecurityManager(config.libraryRealDir);
  const fileToken = localSecurity.getSecurityFile().mcp_bearer_token;
  const envToken = process.env.CHEESES_MCP_BEARER_TOKEN?.trim() ?? "";

  if (envToken.length > 0 && envToken !== fileToken) {
    // fail-closed：客户端配置的令牌与本机安全文件不一致，拒绝建立会话（防旧令牌/错配）。
    process.stderr.write(
      "[cheeses-mcp] 环境变量 CHEESES_MCP_BEARER_TOKEN 与本机安全文件中的令牌不一致，已拒绝启动（fail-closed）。\n",
    );
    process.stderr.write(
      "[cheeses-mcp] 修复建议：在本机设置页「MCP」重新复制最新 stdio 配置后再启动。\n",
    );
    process.exit(2);
  }
  if (envToken.length === 0) {
    process.stderr.write(
      "[cheeses-mcp] 未设置 CHEESES_MCP_BEARER_TOKEN，以本机安全文件中的令牌继续（数据门仍全量审计）。\n",
    );
  }

  // 纯只读消费会话：零 CommandService、零真身写入、零 SQLite 重写，仅装载内存镜像并写审计。
  const store = new SqliteFtsReadModelStore(config.libraryRealDir);
  store.setProjectionEnricher(createOntologyProjectionEnricher(store));
  const initial = store.loadReadOnlySnapshotFromDisk();
  if (initial.load_error) {
    process.stderr.write(`[cheeses-mcp] 警告：知识库加载异常：${initial.load_error}\n`);
  }

  let lastStamp = computeDiskFreshnessStamp(config.libraryRealDir, store);
  let lastSecurityStamp = statStamp(
    path.join(config.libraryRealDir, ".cheeses/local-security.json"),
  );
  let tokenRevoked = false;
  let mcpRef: InstanceType<typeof McpService> | null = null;
  const beforeRead = (): void => {
    const securityStamp = statStamp(
      path.join(config.libraryRealDir, ".cheeses/local-security.json"),
    );
    if (envToken.length > 0 && (tokenRevoked || securityStamp !== lastSecurityStamp)) {
      const freshToken = new LocalSecurityManager(config.libraryRealDir).getSecurityFile()
        .mcp_bearer_token;
      lastSecurityStamp = securityStamp;
      if (freshToken !== envToken) {
        tokenRevoked = true;
        mcpRef?.auditGatewayBlock("auth");
        throw new CheesesError(
          401,
          "MCP_UNAUTHORIZED",
          "本机访问令牌已失效，请重新复制最新 stdio 配置并重连。",
          { remediation: "请在本机设置页「MCP」重新复制最新 stdio 配置后再启动。" },
        );
      }
      tokenRevoked = false;
    }
    const nextStamp = computeDiskFreshnessStamp(config.libraryRealDir, store);
    if (nextStamp !== lastStamp) {
      store.loadReadOnlySnapshotFromDisk();
      lastStamp = computeDiskFreshnessStamp(config.libraryRealDir, store);
    }
  };

  const mcp = new McpService({
    store,
    libraryRealDir: config.libraryRealDir,
    localSecurity,
    beforeRead,
  });
  mcpRef = mcp;

  await mcp.connectStdio();
  process.stderr.write(
    `[cheeses-mcp] 本机 MCP stdio 只读服务已就绪（7 个只读工具；知识库：${config.libraryName}；协议帧走 stdout，诊断只写 stderr）\n`,
  );
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[cheeses-mcp] 运行异常退出：${message}\n`);
  process.exit(1);
});
