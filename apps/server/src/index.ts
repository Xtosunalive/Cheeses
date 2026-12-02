import { CheesesError } from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadServerConfig } from "./boot/config.js";

async function main(): Promise<void> {
  let config: ReturnType<typeof loadServerConfig>;
  try {
    config = loadServerConfig();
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

  const { app, services } = createApp({ libraryRealDir: config.libraryRealDir });
  await services.system.initializeOnBoot();

  const status = services.system.getStatus();
  if (status.load_error) {
    process.stderr.write(`[cheeses] 警告：知识库加载异常：${status.load_error}\n`);
  }

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      process.stdout.write(
        `[cheeses] 本地工作台服务端已启动：http://${info.address}:${info.port}（知识库：${config.libraryName}，版本 v${status.ontology_version}）\n`,
      );
    },
  );

  const shutdown = (signal: string): void => {
    process.stdout.write(`[cheeses] 收到 ${signal}，正在关闭服务端...\n`);
    server.close(() => {
      process.exit(0);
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
