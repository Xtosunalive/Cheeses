import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { API_PATHS, SystemStatusResponseSchema } from "../../packages/shared/src/index.js";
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
import { runM4WakeupSuite } from "./api-sections/m4-wakeup.js";
import { runM5SyncBlacklistSuite } from "./api-sections/m5-sync-blacklist.js";
import { runM6HomonymGroupingSmokeSuite } from "./api-sections/m6-homonym-grouping-smoke.js";
import { runM8ZonesPiiSecuritySuite } from "./api-sections/m8-zones-pii-security.js";
import { runM9AiDiscoveryWikiSuite } from "./api-sections/m9-ai-discovery-wiki.js";
import {
  runIncrementalContractSuite,
  runSecurityBoundarySuite,
} from "./api-sections/security-contract.js";
import {
  type IsolatedServerHandle,
  SAMPLE_NOTES,
  createIsolatedVault,
  patchWatcherViaApi,
  runServerExpectExit,
  startIsolatedServer,
} from "./fixtures.js";

async function runBootFailClosedCase(runCase: CaseRunner): Promise<void> {
  await runCase(
    "0. 启动 fail-closed (缺/无效 CHEESES_LIBRARY_DIR) 与空库状态 (AC-R7-01/02)",
    async () => {
      // Missing CHEESES_LIBRARY_DIR -> non-zero exit
      const missingEnv = await runServerExpectExit({ CHEESES_LIBRARY_DIR: undefined });
      assert.notEqual(
        missingEnv.exitCode,
        0,
        `缺 CHEESES_LIBRARY_DIR 启动必须非零退出，实际 exitCode=${String(missingEnv.exitCode)}`,
      );
      assert.match(
        `${missingEnv.stdout}\n${missingEnv.stderr}`,
        /CHEESES_LIBRARY_DIR/,
        "缺环境变量退出信息必须包含 CHEESES_LIBRARY_DIR 提示",
      );

      // Non-existent CHEESES_LIBRARY_DIR -> non-zero exit
      const nonExistentDir = path.join(os.tmpdir(), `cheeses-does-not-exist-${Date.now()}`);
      const invalidEnv = await runServerExpectExit({ CHEESES_LIBRARY_DIR: nonExistentDir });
      assert.notEqual(
        invalidEnv.exitCode,
        0,
        `不存在目录启动必须非零退出，实际 exitCode=${String(invalidEnv.exitCode)}`,
      );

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
  // M4新增段：⌘K 搜索 / FTS5 反向唤醒 / 索引三态自愈（各自独立隔离库）
  // -------------------------------------------------------------------------
  await runM4SearchSuite(runCase);
  await runM4WakeupSuite(runCase);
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

  // -------------------------------------------------------------------------
  // M8新增段（剧本 10 / GitHub #11）：生长型逻辑知识域授权、模型连通 0 明文、
  // 统一审计流水与 PII 双模式对抗（未授权 403 / 自动跳过 / 自动脱敏还原）
  // -------------------------------------------------------------------------
  await runM8ZonesPiiSecuritySuite(runCase);

  // -------------------------------------------------------------------------
  // M9新增段（剧本 11 + 12 / GitHub #12）：两阶段 LLM 发现全链（围栏出域 / 防幻觉门 /
  // decisions.yaml 指纹 / 坏 JSON 回喂 / PII 双模式 / 增量水位）、同义归并与候选关系审核、
  // Wiki 起草 CAS 双指纹落盘与 AI 偏好契约（各自独立隔离库）
  // -------------------------------------------------------------------------
  await runM9AiDiscoveryWikiSuite(runCase);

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
