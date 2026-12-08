import { CheesesError } from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadServerConfig } from "./boot/config.js";
import { loadLocalMounts } from "./boot/local-mounts.js";
import { performGracefulShutdown } from "./boot/shutdown.js";

async function main(): Promise<void> {
  let config: ReturnType<typeof loadServerConfig>;
  let mounts: ReturnType<typeof loadLocalMounts>;
  try {
    config = loadServerConfig();
    // M5：监听偏好存于 .cheeses/local-mounts.yaml（本机私有，不入 Git）
    mounts = loadLocalMounts(config.libraryRealDir);
  } catch (err) {
    if (err instanceof CheesesError) {
      process.stderr.write(`[cheeses] 启动失败（${err.code}）：${err.message}\n`);
      if (err.remediation) {
        process.stderr.write(`[cheeses] 修复建议：${err.remediation}\n`);
      }
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[cheeses] 启动失败：${msg}\n`);
    }
    process.exit(1);
  }

  const { app, services } = createApp({
    libraryRealDir: config.libraryRealDir,
    watcherEnabled: mounts.watcherEnabled,
    config,
  });
  await services.system.initializeOnBoot();

  if (services.authStack.needsBootstrap()) {
    const token = services.bootstrapOwner.getToken();
    if (token) {
      process.stdout.write(
        `[cheeses] 首次启动引导口令（仅本次有效，创建首个 Owner 后作废）：${token}\n`,
      );
    }
  }

  const status = services.system.getStatus();
  if (status.load_error) {
    process.stderr.write(`[cheeses] 警告：知识库加载异常：${status.load_error}\n`);
  }

  // AC-R1-04：boot 同步完成后再启动 chokidar 实时监听（等待首轮 ready），避免竞态。
  if (services.watcher.isEnabled()) {
    await services.watcher.start();
  }

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      const watcherNote = services.watcher.isEnabled() ? "实时监听：开" : "实时监听：关";
      process.stdout.write(
        `[cheeses] 本地工作台服务端已启动：http://${info.address}:${info.port}（知识库：${config.libraryName}，版本 v${status.ontology_version}，${watcherNote}）\n`,
      );
    },
  );

  // ADR-094③：先停接新连接并限时排空在途请求，再关 watcher 与 collab.sqlite（可测时序见 boot/shutdown.ts）
  const shutdown = (signal: string): void => {
    process.stdout.write(`[cheeses] 收到 ${signal}，正在关闭服务端...\n`);
    performGracefulShutdown({
      server,
      watcher: services.watcher,
      collab: services.collab,
      log: (message) => process.stdout.write(`${message}\n`),
      exit: (code) => process.exit(code),
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[cheeses] 未捕获启动异常：${msg}\n`);
  process.exit(1);
});
