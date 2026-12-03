import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  API_PATHS,
  ConceptWakeupResponseSchema,
  ScanLibraryResponseSchema,
  SearchResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  REPO_ROOT,
  createIsolatedVault,
  startIsolatedServer,
  stripScanStamps,
} from "../fixtures.js";

interface MinimalSqliteDatabase {
  exec: (sql: string) => void;
  close: () => void;
}

/**
 * 从 apps/server 的依赖树运行时解析 better-sqlite3（QA 禁改业务源码与根配置，
 * 亦不得在仓内落任何本机绝对路径字面量——路径一律由 REPO_ROOT 推导）。
 */
function resolveBetterSqlite3Ctor(): new (filename: string) => MinimalSqliteDatabase {
  const requireFromServer = createRequire(path.join(REPO_ROOT, "apps", "server", "index.js"));
  const ctor = requireFromServer("better-sqlite3") as new (
    filename: string,
  ) => MinimalSqliteDatabase;
  assert.equal(typeof ctor, "function", "better-sqlite3 必须可从 apps/server 依赖树解析");
  return ctor;
}

function indexPathOf(vaultDir: string): string {
  return path.join(vaultDir, ".cheeses", "index.sqlite");
}

/** 读取启动基线（counts / ontology_version），供自愈重启前后对比。 */
async function captureStatus(api: ApiClient) {
  return api.expectSuccess("GET", API_PATHS.SYSTEM_STATUS, SystemStatusResponseSchema);
}

async function assertSearchWorks(api: ApiClient): Promise<void> {
  const res = await api.expectSuccess(
    "GET",
    `${API_PATHS.SEARCH}?q=${encodeURIComponent("Kafka")}`,
    SearchResponseSchema,
  );
  assert.ok(
    res.concepts.some((c) => c.name === "Apache Kafka" && c.certification === "certified"),
    "索引自愈重建后 ⌘K 搜索必须能命中已确认概念 Apache Kafka",
  );
  // 反向唤醒同源索引，必须同批可用（严格 Schema 校验即契约校验）
  const kafkaId = res.concepts.find((c) => c.name === "Apache Kafka")?.id;
  assert.ok(kafkaId, "搜索结果必须携带 Apache Kafka 的概念 ID");
  await api.expectSuccess(
    "GET",
    apiPathHelpers.conceptWakeupById(kafkaId!),
    ConceptWakeupResponseSchema,
  );
}

function snapshotTruthBytes(vaultDir: string): Map<string, Buffer> {
  const truthRelPaths = [
    "ontology/ontology.yaml",
    "ontology/sources.yaml",
    "ontology/relations.yaml",
    "ontology/decisions.yaml",
    "concepts/Apache-Kafka.md",
    "notes/kafka.md",
    "notes/redis.md",
    "notes/draft.md",
  ].filter((rel) => fs.existsSync(path.join(vaultDir, rel)));
  return new Map(truthRelPaths.map((rel) => [rel, fs.readFileSync(path.join(vaultDir, rel))]));
}

async function assertSelfHealedRestart(
  vault: IsolatedVault,
  before: Awaited<ReturnType<typeof captureStatus>>,
  label: string,
): Promise<void> {
  const truthBefore = snapshotTruthBytes(vault.dir);
  const server = await startIsolatedServer({ vaultDir: vault.dir });
  try {
    const api = new ApiClient(server.baseUrl, vault);
    const after = await captureStatus(api);
    assert.deepEqual(
      after.counts,
      before.counts,
      `${label}: 自愈重建后 system/status counts 必须与重启前完全一致`,
    );
    assert.equal(
      after.ontology_version,
      before.ontology_version,
      `${label}: 自愈重建后 ontology_version 必须与重启前一致`,
    );
    await assertSearchWorks(api);
    for (const [rel, bytes] of truthBefore.entries()) {
      // M5（AC-R1-04）：启动即跑一次 boot 同步，整批刷新 sources.yaml 每条目的
      // last_scanned_at 扫描戳（契约 06 §三，非内容基线）；该文件按「除扫描戳外
      // 逐字节冻结」比较，其余真身（原始 .md / concepts / ontology.yaml / relations /
      // decisions）仍必须逐字节零改动。
      if (rel === "ontology/sources.yaml") {
        const beforeText = stripScanStamps(bytes.toString("utf8"));
        const afterText = stripScanStamps(
          fs.readFileSync(path.join(vault.dir, rel)).toString("utf8"),
        );
        assert.equal(
          afterText,
          beforeText,
          `${label}: 真身文件 ${rel} 在索引自愈重建后除 last_scanned_at 扫描戳外必须逐字节零改动（条目集合/哈希/路径冻结）`,
        );
        continue;
      }
      assert.equal(
        Buffer.compare(fs.readFileSync(path.join(vault.dir, rel)), bytes),
        0,
        `${label}: 真身文件 ${rel} 在索引自愈重建后必须逐字节零改动`,
      );
    }
  } finally {
    await server.stop();
  }
}

async function runSelfHealStateCase(
  runCase: CaseRunner,
  caseName: string,
  corrupt: (vaultDir: string) => void,
): Promise<void> {
  await runCase(caseName, async () => {
    const vault = createIsolatedVault({ seedNotes: true, seedInitialConcept: true });
    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({ vaultDir: vault.dir });
      const api = new ApiClient(server.baseUrl, vault);
      await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);
      const before = await captureStatus(api);
      await server.stop();
      server = undefined;

      corrupt(vault.dir);

      await assertSelfHealedRestart(vault, before, caseName);
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });
}

/** 剧本 4③ / AC-R6-01：`.cheeses/index.sqlite` 缺失/损坏/版本不符三态启动自愈（API 层）。 */
export async function runM4IndexSelfHealSuite(runCase: CaseRunner): Promise<void> {
  await runSelfHealStateCase(
    runCase,
    "M4 段 11①: 索引自愈 —— 停服删除 .cheeses/index.sqlite 后重启自动重建（计数一致、search 可用、真身零改动）",
    (vaultDir) => {
      for (const suffix of ["", "-wal", "-shm"]) {
        fs.rmSync(`${indexPathOf(vaultDir)}${suffix}`, { force: true });
      }
    },
  );

  await runSelfHealStateCase(
    runCase,
    "M4 段 11②: 索引自愈 —— 垃圾字节覆盖 .cheeses/index.sqlite 后重启自动重建（计数一致、search 可用、真身零改动）",
    (vaultDir) => {
      fs.writeFileSync(
        indexPathOf(vaultDir),
        Buffer.from("THIS IS NOT A SQLITE DATABASE".repeat(64), "utf8"),
      );
    },
  );

  await runSelfHealStateCase(
    runCase,
    "M4 段 11③: 索引自愈 —— better-sqlite3 新建合法空库（缺 schema_version）后重启自动重建（计数一致、search 可用、真身零改动）",
    (vaultDir) => {
      const BetterSqlite3 = resolveBetterSqlite3Ctor();
      const db = new BetterSqlite3(indexPathOf(vaultDir));
      try {
        // 合法 SQLite 文件，但缺 schema_meta.schema_version —— 启动健康检查必须判不健康并重建
        db.exec("PRAGMA journal_mode = WAL;");
        db.exec("CREATE TABLE IF NOT EXISTS decoy_marker (id TEXT PRIMARY KEY);");
      } finally {
        db.close();
      }
    },
  );
}
