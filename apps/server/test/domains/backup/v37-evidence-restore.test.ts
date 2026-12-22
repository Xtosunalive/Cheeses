import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { CommandService } from "../../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { BackupService } from "../../../src/domains/backup/index.js";

/**
 * v3.7 W2（ADR-118）：恢复后历史起点按**已验证清单的 collab_schema_version**判定——
 * - 2.2.x 旧包（证据八表出现前）恢复 → 恰好一行 `restore` 起点，实扫再记；
 * - 2.3.0 新包（含实际证据表为空的空库）恢复 → 零插入，不误记 2.2 起点。
 * 归档手工合成（manifest + .cheeses/collab.sqlite，逐文件 sha256 校验口径一致），
 * 全部夹具跑 `os.tmpdir()`。Windows 兼容：所有 SQLite 句柄在 afterEach 目录清理前
 * 可靠关闭（仓库既有 openEngines/openStores 模式），测试体不做提前 rmSync。
 */

const engines: CollabSqliteEngine[] = [];
const stores: SqliteFtsReadModelStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close();
  }
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTargetVault(): { service: BackupService; collab: CollabSqliteEngine } {
  const vault = createTempVault("cheeses-evidence-restore-");
  tmpDirs.push(vault.dir);
  const collab = CollabSqliteEngine.open(vault.realDir);
  engines.push(collab);
  const auditChain = new AuditChainManager(vault.realDir, collab);
  const store = new SqliteFtsReadModelStore(vault.realDir);
  stores.push(store);
  const command = new CommandService(vault.realDir, store, collab, auditChain);
  const service = new BackupService({
    libraryRealDir: vault.realDir,
    command,
    collab,
    store,
    libraryId: "lib-target",
  });
  return { service, collab };
}

/** 合成最小备份归档：空 collab 快照 + 指定 schema 版本的清单。 */
async function buildArchive(collabSchemaVersion: string): Promise<Buffer> {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-stage-"));
  tmpDirs.push(stage);
  fs.mkdirSync(path.join(stage, ".cheeses"), { recursive: true });
  // 0 字节合法 SQLite 空库：恢复后经前向迁移补建全部表（2.3.0 空库语义 / 2.2.0 旧库语义一致）
  fs.writeFileSync(path.join(stage, ".cheeses", "collab.sqlite"), "");
  const snapshot = fs.readFileSync(path.join(stage, ".cheeses", "collab.sqlite"));
  const manifest = {
    manifest_version: "2.0",
    created_at: "2026-12-22T00:00:00.000Z",
    cheeses_version: "3.7.0",
    collab_schema_version: collabSchemaVersion,
    files: [
      {
        relative_path: ".cheeses/collab.sqlite",
        sha256: crypto.createHash("sha256").update(snapshot).digest("hex"),
        size: snapshot.length,
      },
    ],
    empty_dirs: [],
  };
  fs.writeFileSync(path.join(stage, "backup-manifest.json"), JSON.stringify(manifest));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-out-"));
  tmpDirs.push(outDir);
  const archivePath = path.join(outDir, "archive.tar.gz");
  await tar.create({ gzip: true, file: archivePath, cwd: stage, portable: true }, [
    "backup-manifest.json",
    ".cheeses",
  ]);
  return fs.readFileSync(archivePath);
}

describe("v3.7 W2 恢复历史起点按清单版本判定", () => {
  it("恢复 2.2.0 旧包：恰有一行 restore 历史起点", async () => {
    const { service, collab } = makeTargetVault();
    const archive = await buildArchive("2.2.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    const result = await service.runRestore(new Uint8Array(archive), sha, LOCAL_OWNER_AUTH_CONTEXT);
    expect(result.restored).toBe(true);
    const rows = collab.db
      .prepare(
        "SELECT reason, started_at FROM evidence_history_starts WHERE library_id = 'lib-target'",
      )
      .all() as Array<{ reason: string; started_at: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("restore");
  });

  it("恢复实际为空的 2.3.0 新包：零历史起点插入", async () => {
    const { service, collab } = makeTargetVault();
    const archive = await buildArchive("2.3.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    const result = await service.runRestore(new Uint8Array(archive), sha, LOCAL_OWNER_AUTH_CONTEXT);
    expect(result.restored).toBe(true);
    const rows = collab.db
      .prepare("SELECT reason FROM evidence_history_starts WHERE library_id = 'lib-target'")
      .all() as Array<{ reason: string }>;
    expect(rows).toHaveLength(0);
    // 迁移账已登记 2.3.0（库可正常打开继续使用）
    expect(
      collab.db
        .prepare("SELECT COUNT(*) AS count FROM collab_schema_migrations WHERE version = '2.3.0'")
        .get(),
    ).toEqual({ count: 1 });
  });
});
