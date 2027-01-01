import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";

/** 与已退役 `collab-evidence-schema.ts` 及 `v37-mcp-no-evidence.test.ts` 逐字一致的 8 张表。 */
const RETIRED_EVIDENCE_TABLES = [
  "source_versions",
  "evidence_records",
  "evidence_groups",
  "evidence_group_members",
  "evidence_events",
  "evidence_watermarks",
  "evidence_history_starts",
  "source_sequence_counters",
] as const;

const cleanupDisposers: Array<() => void> = [];
const vaultDirs: string[] = [];

function makeVault(): string {
  const vault = createTempVault("cheeses-v310-retired-");
  vaultDirs.push(vault.realDir);
  fs.writeFileSync(path.join(vault.realDir, "note.md"), "# Note\n\nhello\n", "utf8");
  return vault.realDir;
}

afterEach(() => {
  while (cleanupDisposers.length > 0) {
    try {
      cleanupDisposers.pop()?.();
    } catch {
      // 逐项独立兜底释放，避免单个异常阻断其余句柄关闭
    }
  }
  while (vaultDirs.length > 0) {
    const dir = vaultDirs.pop();
    if (dir) {
      closeSqliteHandlesInDir(dir);
    }
  }
});

describe("v3.10 W1 整链退役回归", () => {
  it("creates fresh collab.sqlite without any of the 8 retired v3.7 evidence tables", () => {
    const vaultDir = makeVault();
    const collab = CollabSqliteEngine.open(vaultDir);
    cleanupDisposers.push(() => collab.close());

    const rows = collab.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(rows.map((r) => r.name));
    for (const retired of RETIRED_EVIDENCE_TABLES) {
      expect(tableNames.has(retired), `unexpected retired table: ${retired}`).toBe(false);
    }
  });

  it("returns 404 for retired evidence and semantic compile routes", async () => {
    const vaultDir = makeVault();
    const { app, services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    cleanupDisposers.push(
      () => services.summaryOnDemand.dispose(),
      () => services.embeddingQueue.dispose(),
      () => services.vectors.close(),
      () => {
        if ("close" in services.store && typeof services.store.close === "function") {
          services.store.close();
        }
      },
      () => services.collab.close(),
    );
    await services.system.initializeOnBoot();

    for (const endpoint of [
      "/api/evidence/groups",
      "/api/evidence/events",
      "/api/evidence/records",
      "/api/summary/compile/status",
    ]) {
      const res = await app.request(endpoint);
      expect(res.status).toBe(404);
    }
  });
});
