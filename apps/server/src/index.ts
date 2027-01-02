import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadServerConfig } from "./boot/config.js";
import { runStartupLifecycleSweep } from "./boot/lifecycle-sweep.js";
import { loadLocalMounts } from "./boot/local-mounts.js";
import { performGracefulShutdown } from "./boot/shutdown.js";
import { resolveDefaultRegistryPath } from "./core/library-registry.js";

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
};

function resolveWebDistDir(): string | null {
  const mode = process.env.CHEESES_SERVE_WEB?.trim().toLowerCase();
  if (mode === "false" || mode === "0") return null;
  const candidate =
    process.env.CHEESES_WEB_DIST_DIR?.trim() || path.resolve(import.meta.dirname, "../../web/dist");
  const indexHtml = path.join(candidate, "index.html");
  return fs.existsSync(indexHtml) ? fs.realpathSync(candidate) : null;
}

export function tryServeWebAsset(webDistRealDir: string, request: Request): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/")
  ) {
    return null;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (decodedPath.includes("\0") || decodedPath.split(/[/\\]+/).includes("..")) {
    return new Response("Forbidden", { status: 403 });
  }
  const relPath = decodedPath.replace(/^\/+/, "");
  const resolved = path.resolve(webDistRealDir, relPath || "index.html");
  const relCheck = path.relative(webDistRealDir, resolved);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    return new Response("Forbidden", { status: 403 });
  }
  const baseHeaders: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
  let isExistingFile = false;
  try {
    isExistingFile = fs.existsSync(resolved) && fs.statSync(resolved).isFile();
  } catch {
    return new Response("Not Found", { status: 404, headers: baseHeaders });
  }
  if (!isExistingFile) {
    const requestedExt = path.extname(relPath).toLowerCase();
    if (relPath.startsWith("assets/") || (requestedExt.length > 0 && requestedExt !== ".html")) {
      return new Response("Not Found", { status: 404, headers: baseHeaders });
    }
  }
  const target = isExistingFile ? resolved : path.join(webDistRealDir, "index.html");
  let targetReal: string;
  try {
    targetReal = fs.realpathSync(target);
  } catch {
    return new Response("Not Found", { status: 404, headers: baseHeaders });
  }
  const realCheck = path.relative(webDistRealDir, targetReal);
  if (realCheck.startsWith("..") || path.isAbsolute(realCheck)) {
    return new Response("Forbidden", { status: 403 });
  }
  const ext = path.extname(targetReal).toLowerCase();
  const isImmutableAsset =
    realCheck.startsWith(`assets${path.sep}`) || realCheck.startsWith("assets/");
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Content-Type": STATIC_MIME_TYPES[ext] ?? "application/octet-stream",
    "Cache-Control": isImmutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
  };
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  try {
    return new Response(fs.readFileSync(targetReal), { status: 200, headers });
  } catch {
    return new Response("Not Found", { status: 404, headers: baseHeaders });
  }
}

async function main(): Promise<void> {
  let config: ReturnType<typeof loadServerConfig>;
  let watcherEnabled = true;
  try {
    config = loadServerConfig();
    if (!config.welcomeMode) {
      // M5：监听偏好存于 .cheeses/local-mounts.yaml（本机私有，不入 Git）
      watcherEnabled = loadLocalMounts(config.libraryRealDir).watcherEnabled;
    }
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

  const { app, services, hasActiveRuntime, releaseLock } = createApp({
    ...(config.welcomeMode ? {} : { libraryRealDir: config.libraryRealDir }),
    registryPath: resolveDefaultRegistryPath(),
    watcherEnabled,
    config,
    lockLibrary: true,
  });
  process.on("exit", () => releaseLock());

  let startupOntologyVersion = 1;
  if (!config.welcomeMode) {
    await services.system.initializeOnBoot();

    // v2.1 M19（ARE DRAFT_LIFECYCLE / 契约 06 §5.6）：启动遗留清扫——挂起提案过期；
    // 实际回收条目时以 system 身份入哈希审计链（lifecycle.sweep）。
    const lifecycleSweep = await runStartupLifecycleSweep({
      store: services.store,
      collab: services.collab,
      auditChain: services.auditChain,
    });
    if (lifecycleSweep.expiredProposals.length > 0) {
      process.stdout.write(
        `[cheeses] 生命周期清扫：过期挂起提案 ${lifecycleSweep.expiredProposals.length} 条已回收\n`,
      );
    }

    if (services.authStack.needsBootstrap()) {
      const token = services.bootstrapOwner.getToken();
      if (token) {
        process.stdout.write(
          `[cheeses] 首次启动引导口令（仅本次有效，创建首个 Owner 后作废）：${token}\n`,
        );
      }
    }

    const status = services.system.getStatus();
    startupOntologyVersion = status.ontology_version;
    if (status.load_error) {
      process.stderr.write(`[cheeses] 警告：知识库加载异常：${status.load_error}\n`);
    }

    // AC-R1-04：boot 同步完成后再启动 chokidar 实时监听（等待首轮 ready），避免竞态。
    if (services.watcher.isEnabled()) {
      await services.watcher.start();
    }
  }

  const webDistRealDir = resolveWebDistDir();
  const fetchHandler: typeof app.fetch = webDistRealDir
    ? (request, env, executionCtx) => {
        const assetResponse = tryServeWebAsset(webDistRealDir, request);
        if (assetResponse) return assetResponse;
        return app.fetch(request, env, executionCtx);
      }
    : app.fetch;

  const server = serve(
    {
      fetch: fetchHandler,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      const webNote = webDistRealDir ? "，已托管前端界面" : "";
      if (config.welcomeMode) {
        process.stdout.write(
          `[cheeses] 本地工作台服务端已启动：http://${info.address}:${info.port}（欢迎模式：等待选择本地笔记目录或体验示例笔记${webNote}）\n`,
        );
        return;
      }
      const watcherNote = services.watcher.isEnabled() ? "实时监听：开" : "实时监听：关";
      process.stdout.write(
        `[cheeses] 本地工作台服务端已启动：http://${info.address}:${info.port}（知识库：${config.libraryName}，版本 v${startupOntologyVersion}，${watcherNote}${webNote}）\n`,
      );
    },
  );

  // ADR-094③：先停接新连接并限时排空在途请求，再关 watcher 与 collab.sqlite（可测时序见 boot/shutdown.ts）
  const shutdown = (signal: string): void => {
    process.stdout.write(`[cheeses] 收到 ${signal}，正在关闭服务端...\n`);
    performGracefulShutdown({
      server,
      watcher: {
        close: () => (hasActiveRuntime() ? services.watcher.close() : undefined),
      },
      store: {
        close: () => {
          if (
            hasActiveRuntime() &&
            "close" in services.store &&
            typeof services.store.close === "function"
          ) {
            services.store.close();
          }
        },
      },
      collab: {
        close: () => {
          if (hasActiveRuntime()) {
            services.collab.close();
          }
        },
      },
      releaseLock,
      log: (message) => process.stdout.write(`${message}\n`),
      exit: (code) => process.exit(code),
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectEntry) {
  main().catch((err: unknown) => {
    if (err instanceof CheesesError) {
      process.stderr.write(`[cheeses] 启动失败（${err.code}）：${err.message}\n`);
      if (err.remediation) {
        process.stderr.write(`[cheeses] 修复建议：${err.remediation}\n`);
      }
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[cheeses] 未捕获启动异常：${msg}\n`);
    }
    process.exit(1);
  });
}
