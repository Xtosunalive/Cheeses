/**
 * M10 本机 MCP stdio 独立只读入口（契约 07 §2.3 / AC-R10-01 / ADR-053）：
 * - 协议帧走 stdout，本入口与全部引导路径对 stdout 零写入；任何说明/错误一律 stderr；
 * - fail-closed：缺 `CHEESES_LIBRARY_DIR` 拒绝启动；env `CHEESES_MCP_BEARER_TOKEN`
 *   已设置时必须与本机安全文件令牌一致（不一致非零码退出），未设置则以文件令牌继续；
 * - 绑定 `AIConsumer` 只读身份，复用与 HTTP 完全相同的 7 工具只读服务层；
 * - 零写权：不导 Command、不做任何真身写（Rule 1 / Rule 3 / Rule 8）。
 */

// stdout 零噪声第一保证（P1-2 加固）：任何模块加载前无条件锁静默日志——pino 默认
// 出口是 stdout 且 `resolveLogLevel()` 优先读外部变量；若仅 `??=` 兜底，用户 shell/
// `.env` 导出的 `CHEESES_LOG_LEVEL=debug` 会让日志行污染 stdout JSON-RPC 协议帧、
// 击穿 stdio 客户端连接。stdio 模式日志级别不对外开放（core/logger 出口重定向归
// core 写锁，本入口以环境变量单点压制；诊断需求走 stderr 侧自有输出）。
process.env.CHEESES_LOG_LEVEL = "silent";

async function main(): Promise<void> {
  const { loadDotEnv, loadServerConfig } = await import("./boot/config.js");
  const { CheesesError } = await import("@cheeses/shared");
  const { LocalSecurityManager } = await import("./core/local-security.js");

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
      "[cheeses-mcp] 修复建议：在本机设置页「模型与 MCP」重新复制最新 stdio 配置后再启动。\n",
    );
    process.exit(2);
  }
  if (envToken.length === 0) {
    process.stderr.write(
      "[cheeses-mcp] 未设置 CHEESES_MCP_BEARER_TOKEN，以本机安全文件中的令牌继续（数据门仍全量审计）。\n",
    );
  }

  // 只读消费会话：完整组合根（读模型 boot 自检 + 审计清理），但绝不起 HTTP 服务与实时监听。
  const { createApp } = await import("./app.js");
  const { services } = createApp({
    libraryRealDir: config.libraryRealDir,
    watcherEnabled: false,
  });
  await services.system.initializeOnBoot();
  const loadError = services.store.getMeta().loadError;
  if (loadError) {
    process.stderr.write(`[cheeses-mcp] 警告：知识库加载异常：${loadError}\n`);
  }

  await services.mcp.connectStdio();
  process.stderr.write(
    `[cheeses-mcp] 本机 MCP stdio 只读服务已就绪（7 个只读工具；知识库：${config.libraryName}；协议帧走 stdout，诊断只写 stderr）\n`,
  );
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[cheeses-mcp] 运行异常退出：${message}\n`);
  process.exit(1);
});
