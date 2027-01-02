import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  DocumentsTreeResponseSchema,
  MountDemoLibraryResponseSchema,
  RegisterLibraryResponseSchema,
  SystemStatusResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  ApiClient,
  type CaseResult,
  type CaseRunner,
  type GoldenContext,
  createGoldenScenarioState,
  snapshotVaultFiles,
} from "./api-e2e-context.js";
import { runGoldenScenario1 } from "./api-sections/golden-scenario-1.js";
import { runGoldenScenario2 } from "./api-sections/golden-scenario-2.js";
import { runGoldenScenario5 } from "./api-sections/golden-scenario-5.js";
import { runGoldenScenarios34 } from "./api-sections/golden-scenarios-3-4.js";
import { runM4IndexSelfHealSuite } from "./api-sections/m4-index-selfheal.js";
import { runM4SearchSuite } from "./api-sections/m4-search.js";
import { runM5SyncBlacklistSuite } from "./api-sections/m5-sync-blacklist.js";
import { runM6HomonymGroupingSmokeSuite } from "./api-sections/m6-homonym-grouping-smoke.js";
import {
  runIncrementalContractSuite,
  runSecurityBoundarySuite,
} from "./api-sections/security-contract.js";
import {
  type IsolatedServerHandle,
  REPO_ROOT,
  SAMPLE_NOTES,
  SERVER_ENTRY,
  allocateFreePort,
  createIsolatedVault,
  patchWatcherViaApi,
  runServerExpectExit,
  startIsolatedServer,
} from "./fixtures.js";

async function startWelcomeServer(registryPath: string): Promise<{
  readonly baseUrl: string;
  readonly stop: () => Promise<void>;
}> {
  const port = await allocateFreePort();
  const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
  const env: NodeJS.ProcessEnv = { ...process.env };
  Reflect.deleteProperty(env, "CHEESES_LIBRARY_DIR");
  Reflect.deleteProperty(env, "CHEESES_AUTH_MODE");
  Reflect.deleteProperty(env, "CHEESES_TRUST_PROXY");
  env.CHEESES_LIBRARY_REGISTRY_PATH = registryPath;
  env.HOST = "127.0.0.1";
  env.PORT = String(port);

  const child: ChildProcess = spawn(
    process.execPath,
    [tsxCli, "--conditions=development", SERVER_ENTRY],
    {
      cwd: REPO_ROOT,
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let logs = "";
  child.stdout?.on("data", (buf: Buffer) => {
    logs += buf.toString("utf8");
  });
  child.stderr?.on("data", (buf: Buffer) => {
    logs += buf.toString("utf8");
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const killTree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    killTree("SIGTERM");
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 4000)),
    ]);
    if (timedOut && child.exitCode === null && child.signalCode === null) {
      killTree("SIGKILL");
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1500))]);
    }
  };

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Welcome 服务提前退出 (${String(child.exitCode)}):\n${logs}`);
      }
      try {
        const res = await fetch(`${baseUrl}${API_PATHS.AUTH_STATUS}`, {
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) {
          return { baseUrl, stop };
        }
      } catch {
        // retry until ready
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`等待 Welcome 服务就绪超时:\n${logs}`);
  } catch (err) {
    await stop();
    throw err;
  }
}

async function runBootFailClosedCase(runCase: CaseRunner): Promise<void> {
  await runCase(
    "0. 启动 fail-closed (v3.16 AC-R15-05/AC-R7-12) 与 Welcome/Demo/切库流程",
    async () => {
      // Missing CHEESES_LIBRARY_DIR under required / non-loopback / trustProxy -> non-zero exit
      const [missingReq, missingLan, missingProxy] = await Promise.all([
        runServerExpectExit({
          CHEESES_LIBRARY_DIR: undefined,
          CHEESES_AUTH_MODE: "required",
        }),
        runServerExpectExit({
          CHEESES_LIBRARY_DIR: undefined,
          HOST: "0.0.0.0",
        }),
        runServerExpectExit({
          CHEESES_LIBRARY_DIR: undefined,
          CHEESES_TRUST_PROXY: "true",
        }),
      ]);
      for (const result of [missingReq, missingLan, missingProxy]) {
        assert.notEqual(
          result.exitCode,
          0,
          `受限模式缺 CHEESES_LIBRARY_DIR 启动必须非零退出，实际 exitCode=${String(result.exitCode)}`,
        );
        assert.match(
          `${result.stdout}\n${result.stderr}`,
          /CHEESES_LIBRARY_DIR/,
          "缺环境变量退出信息必须包含 CHEESES_LIBRARY_DIR 提示",
        );
      }

      // Non-existent CHEESES_LIBRARY_DIR -> non-zero exit
      const nonExistentDir = path.join(os.tmpdir(), `cheeses-does-not-exist-${Date.now()}`);
      const invalidEnv = await runServerExpectExit({ CHEESES_LIBRARY_DIR: nonExistentDir });
      assert.notEqual(
        invalidEnv.exitCode,
        0,
        `不存在目录启动必须非零退出，实际 exitCode=${String(invalidEnv.exitCode)}`,
      );

      // Isolated real-process Welcome mode -> Demo Library -> switch to user vault
      const welcomeRegDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-welcome-reg-"));
      const welcomeRegPath = path.join(welcomeRegDir, "libraries.json");
      const userSwitchVault = createIsolatedVault();
      let welcomeHandle:
        | { readonly baseUrl: string; readonly stop: () => Promise<void> }
        | undefined;
      try {
        welcomeHandle = await startWelcomeServer(welcomeRegPath);

        const welcomeStatusRes = await fetch(`${welcomeHandle.baseUrl}${API_PATHS.SYSTEM_STATUS}`);
        assert.equal(welcomeStatusRes.status, 200);
        const welcomeStatus = SystemStatusResponseSchema.parse(await welcomeStatusRes.json());
        assert.equal(welcomeStatus.welcome_mode, true);
        assert.equal(welcomeStatus.is_demo, false);

        const guardedConceptsRes = await fetch(`${welcomeHandle.baseUrl}${API_PATHS.CONCEPTS}`);
        assert.equal(guardedConceptsRes.status, 503);
        const guardedBody = (await guardedConceptsRes.json()) as { error: { code: string } };
        assert.equal(guardedBody.error.code, "LIBRARY_NOT_SELECTED");

        const mountDemoRes = await fetch(`${welcomeHandle.baseUrl}${API_PATHS.LIBRARY_DEMO}`, {
          method: "POST",
        });
        assert.equal(mountDemoRes.status, 200);
        const mountDemo = MountDemoLibraryResponseSchema.parse(await mountDemoRes.json());
        assert.equal(mountDemo.library.is_demo, true);

        const demoStatus = SystemStatusResponseSchema.parse(
          await (await fetch(`${welcomeHandle.baseUrl}${API_PATHS.SYSTEM_STATUS}`)).json(),
        );
        assert.equal(demoStatus.welcome_mode, false);
        assert.equal(demoStatus.is_demo, true);

        const demoTree = DocumentsTreeResponseSchema.parse(
          await (await fetch(`${welcomeHandle.baseUrl}${API_PATHS.DOCUMENTS_TREE}`)).json(),
        );
        assert.equal(demoTree.total, 7);

        const switchRes = await fetch(`${welcomeHandle.baseUrl}${API_PATHS.LIBRARIES}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            root_path: userSwitchVault.dir,
            display_name: userSwitchVault.name,
            activate: true,
          }),
        });
        assert.equal(switchRes.status, 201);
        RegisterLibraryResponseSchema.parse(await switchRes.json());

        const switchedStatus = SystemStatusResponseSchema.parse(
          await (await fetch(`${welcomeHandle.baseUrl}${API_PATHS.SYSTEM_STATUS}`)).json(),
        );
        assert.equal(switchedStatus.welcome_mode, false);
        assert.equal(switchedStatus.is_demo, false);
        assert.equal(switchedStatus.library_name, userSwitchVault.name);
        assert.equal(switchedStatus.counts.docs, 0);
      } finally {
        await welcomeHandle?.stop();
        userSwitchVault.cleanup();
        fs.rmSync(welcomeRegDir, { recursive: true, force: true });
      }

      // Honest empty vault check
      const emptyVault = createIsolatedVault();
      let emptyServer: IsolatedServerHandle | undefined;
      try {
        emptyServer = await startIsolatedServer({ vaultDir: emptyVault.dir });
        const api = new ApiClient(emptyServer.baseUrl, emptyVault);
        const status = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(status.library_name, emptyVault.name);
        assert.equal(status.load_error, null);
        assert.equal(status.counts.docs, 0);
        assert.equal(status.counts.concepts, 0);
        assert.equal(status.counts.pending_concepts, 0);
        assert.equal(status.counts.relations, 0);
      } finally {
        await emptyServer?.stop();
        emptyVault.cleanup();
      }
    },
  );
}

export async function runApiE2E(): Promise<{
  passed: number;
  failed: number;
  results: CaseResult[];
}> {
  const results: CaseResult[] = [];

  const runCase: CaseRunner = async (name, fn) => {
    const start = Date.now();
    try {
      await fn();
      results.push({ name, passed: true, durationMs: Date.now() - start });
      console.log(`  [PASS] ${name} (${Date.now() - start}ms)`);
    } catch (err) {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      results.push({ name, passed: false, error: message, durationMs: Date.now() - start });
      console.error(`  [FAIL] ${name} (${Date.now() - start}ms)\n    ${message}`);
    }
  };

  console.log("=== cheeses 0.2 M4+M5+M6 Red-Team API E2E Suite ===");

  await runBootFailClosedCase(runCase);

  // -------------------------------------------------------------------------
  // Main Isolated Vault for Golden Scenarios 1-5 + Red-Team Security Suite
  // -------------------------------------------------------------------------
  const vault = createIsolatedVault({
    seedNotes: true,
    seedInitialConcept: true,
    seedExcludedNoise: true,
  });

  let server: IsolatedServerHandle | undefined;

  try {
    const preScanSnapshots = snapshotVaultFiles(vault.dir, Object.keys(SAMPLE_NOTES));

    server = await startIsolatedServer({ vaultDir: vault.dir });
    // 剧本 1–5 / 红队段按「显式改盘 + 手动校准」的确定性顺序推进，M5 起服务端默认开启
    // 实时监听会与本序列竞态（如删文先被 watcher 清退导致 auto_removed_docs 断言落空），
    // 因此主金库显式关闭监听；watcher 语义由 M5 独立隔离金库专项覆盖。
    await patchWatcherViaApi(server.baseUrl, vault, false);
    const api = new ApiClient(server.baseUrl, vault);
    const ctx: GoldenContext = {
      api,
      baseUrl: server.baseUrl,
      vault,
      state: createGoldenScenarioState(),
      preScanSnapshots,
    };

    await runGoldenScenario1(runCase, ctx);
    await runGoldenScenario2(runCase, ctx);
    await runGoldenScenarios34(runCase, ctx);
    await runGoldenScenario5(runCase, ctx);
    await runSecurityBoundarySuite(runCase, ctx);
    await runIncrementalContractSuite(runCase, ctx);
  } finally {
    await server?.stop();
    vault.cleanup();
  }

  // -------------------------------------------------------------------------
  // M4新增段：⌘K 搜索 / 索引三态自愈（各自独立隔离库）
  // -------------------------------------------------------------------------
  await runM4SearchSuite(runCase);
  await runM4IndexSelfHealSuite(runCase);

  // -------------------------------------------------------------------------
  // M5新增段（剧本 8 / GitHub #8）：实时同步、目录黑名单、tree 矩阵、watcher 开关、
  // 手动校准与重建兜底（各自独立隔离库，默认监听开启）
  // -------------------------------------------------------------------------
  await runM5SyncBlacklistSuite(runCase);

  // -------------------------------------------------------------------------
  // M6新增段（剧本 9 / GitHub #9）：同文按行号消歧同名概念、4 维分组、出处聚合
  // 与 200 篇脱敏笔记轻量冒烟验证（漂移 ≤ 2s、⌘K ≤ 200ms）
  // -------------------------------------------------------------------------
  await runM6HomonymGroupingSmokeSuite(runCase);

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  console.log(`\n=== API E2E 完成: ${passed} passed, ${failed} failed ===`);
  return { passed, failed, results };
}

// Run when executed directly via `tsx tests/e2e/api-e2e.ts`
const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  runApiE2E()
    .then(({ failed }) => {
      process.exit(failed === 0 ? 0 : 1);
    })
    .catch((err) => {
      console.error("[FATAL] API E2E 运行器异常退出:", err);
      process.exit(1);
    });
}
