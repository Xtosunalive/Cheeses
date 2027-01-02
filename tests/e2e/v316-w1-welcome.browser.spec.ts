import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { API_PATHS } from "../../packages/shared/src/index.js";
import { expect, navigateToView, test } from "./browser-helpers.js";
import {
  type IsolatedVault,
  REPO_ROOT,
  SERVER_ENTRY,
  WEB_DIR,
  allocateFreePort,
  createIsolatedVault,
  writeTextFile,
} from "./fixtures.js";

interface WelcomeFullStackHandle {
  readonly apiBaseUrl: string;
  readonly webBaseUrl: string;
  stop: () => Promise<void>;
}

async function killProcessTree(child: ChildProcess, timeoutMs = 4000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  const sendSignal = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) return;
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // already dead
      }
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // already dead
      }
    }
  };
  sendSignal("SIGTERM");
  const timedOut = await Promise.race([
    exitPromise.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
  ]);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    sendSignal("SIGKILL");
    await Promise.race([exitPromise, new Promise<void>((resolve) => setTimeout(resolve, 1500))]);
  }
}

async function waitForHttpReady(
  url: string,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs = 25_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "未收到响应";
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `子进程提前退出 (code=${String(child.exitCode)}, signal=${String(child.signalCode)})\n${getLogs()}`,
      );
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`等待 ${url} 就绪超时 (${timeoutMs}ms): ${lastErr}\n${getLogs()}`);
}

function startGatewayProxy(
  gatewayPort: number,
  apiPort: number,
  vitePort: number,
): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = req.url ?? "/";
      const isApi = reqUrl === "/api" || reqUrl.startsWith("/api/") || reqUrl.startsWith("/api?");
      const targetPort = isApi ? apiPort : vitePort;
      const proxyReq = http.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: reqUrl,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        },
      );
      proxyReq.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end(`Welcome E2E gateway proxy error: ${err.message}`);
      });
      req.pipe(proxyReq, { end: true });
    });
    server.once("error", reject);
    server.listen(gatewayPort, "127.0.0.1", () => resolve(server));
  });
}

async function startIsolatedWelcomeFullStack(): Promise<WelcomeFullStackHandle> {
  const registryDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-pw-welcome-reg-"));
  const registryPath = path.join(registryDir, "libraries.json");
  const [apiPort, vitePort, gatewayPort] = await Promise.all([
    allocateFreePort(),
    allocateFreePort(),
    allocateFreePort(),
  ]);

  const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
  const vitePkg = createRequire(path.join(WEB_DIR, "package.json")).resolve("vite/package.json");
  const viteCli = path.join(path.dirname(vitePkg), "bin/vite.js");

  const serverEnv: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "CHEESES_LIBRARY_DIR"),
  );
  serverEnv.CHEESES_LIBRARY_REGISTRY_PATH = registryPath;
  serverEnv.CHEESES_AUTH_MODE = "disabled_local_only";
  serverEnv.CHEESES_SERVE_WEB = "false";
  serverEnv.HOST = "127.0.0.1";
  serverEnv.PORT = String(apiPort);

  let serverChild: ChildProcess | undefined;
  let viteChild: ChildProcess | undefined;
  let gatewayServer: http.Server | undefined;

  const cleanup = async (): Promise<void> => {
    if (gatewayServer) {
      gatewayServer.closeAllConnections?.();
      await new Promise<void>((resolve) => gatewayServer?.close(() => resolve()));
    }
    if (viteChild) await killProcessTree(viteChild);
    if (serverChild) await killProcessTree(serverChild);
    fs.rmSync(registryDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };

  try {
    const serverLogs: string[] = [];
    serverChild = spawn(process.execPath, [tsxCli, "--conditions=development", SERVER_ENTRY], {
      cwd: REPO_ROOT,
      env: serverEnv,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverChild.stdout?.on("data", (buf: Buffer) => serverLogs.push(buf.toString("utf8")));
    serverChild.stderr?.on("data", (buf: Buffer) => serverLogs.push(buf.toString("utf8")));

    const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
    await waitForHttpReady(`${apiBaseUrl}${API_PATHS.AUTH_STATUS}`, serverChild, () =>
      serverLogs.join(""),
    );

    const viteLogs: string[] = [];
    viteChild = spawn(
      process.execPath,
      [viteCli, "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"],
      {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          CHEESES_API_TARGET: apiBaseUrl,
          VITE_API_TARGET: apiBaseUrl,
        },
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    viteChild.stdout?.on("data", (buf: Buffer) => viteLogs.push(buf.toString("utf8")));
    viteChild.stderr?.on("data", (buf: Buffer) => viteLogs.push(buf.toString("utf8")));

    await waitForHttpReady(`http://127.0.0.1:${vitePort}/`, viteChild, () => viteLogs.join(""));
    gatewayServer = await startGatewayProxy(gatewayPort, apiPort, vitePort);

    let stopped = false;
    return {
      apiBaseUrl,
      webBaseUrl: `http://127.0.0.1:${gatewayPort}`,
      stop: async () => {
        if (stopped) return;
        stopped = true;
        await cleanup();
      },
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

async function ensureTheme(page: Page, target: "light" | "dark"): Promise<void> {
  const wantDark = target === "dark";
  for (let i = 0; i < 3; i += 1) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark === wantDark) return;
    await page.getByTestId("action-toggle-theme").click();
  }
  const finalDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  expect(finalDark).toBe(wantDark);
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label} 出现横向溢出 (scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

test.describe("v3.16 W1 零库 Welcome 引导页与只读示例库 E2E", () => {
  let stack: WelcomeFullStackHandle | undefined;
  let userVault: IsolatedVault | undefined;

  test.beforeAll(async () => {
    userVault = createIsolatedVault({ seedInitialConcept: false, seedNotes: false });
    writeTextFile(
      userVault.dir,
      "my-personal-note.md",
      "# My Personal Vault Note\n\nTokenMyUserVault2026。\n",
    );
    stack = await startIsolatedWelcomeFullStack();
  });

  test.afterAll(async () => {
    if (stack) await stack.stop();
    if (userVault) userVault.cleanup();
  });

  test("Welcome 引导页、示例库只读体验、切换自有目录与 1024px 零横向溢出", async ({ page }) => {
    if (!stack || !userVault) throw new Error("Welcome stack not ready");

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const status503Urls: string[] = [];
    let allowInvalidPathConsoleError = false;

    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (
        text.startsWith("Warning: [antd:") ||
        text.includes("flushSync was called from inside a lifecycle method")
      ) {
        return;
      }
      if (allowInvalidPathConsoleError && text.includes("Failed to load resource")) return;
      consoleErrors.push(text);
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() === 503) status503Urls.push(`${res.status()} ${res.url()}`);
    });

    // a) 无激活库打开 /：渲染 welcome-page，无侧栏、无登录门卫、零控制台/页面报错、零 503
    await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
    await expect(page.getByTestId("welcome-page")).toBeVisible();
    await expect(page.getByTestId("nav-rail")).toHaveCount(0);
    await expect(page.getByTestId("auth-gate")).toHaveCount(0);
    await expect(page.getByTestId("auth-gate-loading")).toHaveCount(0);
    expect(status503Urls).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);

    // b) 切换预览页签更新原文定位预览与 MCP 引用条
    const specimen = page.getByTestId("welcome-live-specimen");
    const mcpStrip = page.getByTestId("welcome-specimen-mcp");
    await specimen.getByText("发版回滚步骤").click();
    await expect(specimen).toContainText("运维手册/release-rollback-checklist.md");
    await expect(mcpStrip).toContainText("运维手册/release-rollback-checklist.md:27-28");
    await expect(mcpStrip).toContainText("切回上一稳定镜像");

    await specimen.getByText("P18 告警").click();
    await expect(specimen).toContainText("工程复盘/p18-gateway-timeout.md");
    await expect(mcpStrip).toContainText("工程复盘/p18-gateway-timeout.md:19-20");
    await expect(mcpStrip).toContainText("连接池耗尽后健康检查仍返回 200");

    // f-1) 1024x720 下验证 Welcome 页在浅色与深色主题均无横向溢出
    await page.setViewportSize({ width: 1024, height: 720 });
    await ensureTheme(page, "light");
    await assertNoHorizontalOverflow(page, "Welcome 浅色 1024x720");
    await ensureTheme(page, "dark");
    await assertNoHorizontalOverflow(page, "Welcome 深色 1024x720");
    await ensureTheme(page, "light");
    await page.setViewportSize({ width: 1440, height: 900 });

    // c) 输入不存在目录点击打开：内联展示 welcome-error-alert 且保留输入文本
    const missingDir = path.join(os.tmpdir(), "cheeses-nonexistent-welcome-dir-v316");
    const dirInput = page.getByTestId("welcome-dir-input");
    await dirInput.fill(missingDir);
    allowInvalidPathConsoleError = true;
    await page.getByTestId("btn-welcome-open-dir").click();
    await expect(page.getByTestId("welcome-error-alert")).toBeVisible();
    allowInvalidPathConsoleError = false;
    await expect(dirInput).toHaveValue(missingDir);

    // d) 点击先用示例笔记体验：挂载只读示例库、落 #/search、展示横幅、概念库与图谱可读且无报错
    await page.getByTestId("btn-welcome-try-demo").click();
    await expect(page).toHaveURL(/#\/search$/, { timeout: 15_000 });
    await expect(page.getByTestId("demo-library-banner")).toBeVisible();
    await expect(page.getByTestId("demo-library-banner")).toContainText("当前正在浏览示例笔记");
    await expect(page.getByTestId("btn-switch-from-demo")).toBeVisible();
    await expect(page.getByTestId("btn-switch-from-demo")).toContainText("切换为我的目录");

    await navigateToView(page, "概念库");
    await expect(page.getByText("健康检查探针").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("发版回滚预案").first()).toBeVisible();
    await expect(page.getByText("可溯源引用").first()).toBeVisible();

    await navigateToView(page, "图谱");
    await expect(page.getByTestId("graph-view")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("graph-node").first()).toBeVisible({ timeout: 15_000 });
    expect(await page.getByTestId("graph-node").count()).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("graph-edge").first()).toBeVisible();
    expect(await page.getByTestId("graph-edge").count()).toBeGreaterThanOrEqual(1);

    // f-2) 1024x720 下验证 Demo 工作区在浅色与深色主题均无横向溢出
    await page.goto(`${stack.webBaseUrl}/#/search`, { waitUntil: "networkidle" });
    await page.setViewportSize({ width: 1024, height: 720 });
    await ensureTheme(page, "light");
    await assertNoHorizontalOverflow(page, "Demo 工作区浅色 1024x720");
    await ensureTheme(page, "dark");
    await assertNoHorizontalOverflow(page, "Demo 工作区深色 1024x720");
    await ensureTheme(page, "light");
    await page.setViewportSize({ width: 1440, height: 900 });

    // e) 点击「切换为我的目录」打开管理弹窗并切入用户隔离目录：落 #/search、横幅消失、数据源可见用户笔记
    await page.getByTestId("btn-switch-from-demo").click();
    await expect(
      page.getByTestId("manage-libraries-modal").getByRole("dialog", { name: "管理知识库" }),
    ).toBeVisible();
    await page.getByTestId("input-library-root-path").fill(userVault.realDir);
    await page.getByTestId("btn-register-and-switch-library").click();

    await expect(page).toHaveURL(/#\/search$/, { timeout: 15_000 });
    await expect(page.getByTestId("demo-library-banner")).toHaveCount(0);

    await navigateToView(page, "数据源");
    await expect(
      page.locator('[data-testid="doc-tree-file"][data-doc-path="my-personal-note.md"]'),
    ).toBeVisible({ timeout: 15_000 });

    expect(status503Urls).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
