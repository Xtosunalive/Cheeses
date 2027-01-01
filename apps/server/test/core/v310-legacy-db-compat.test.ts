import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

const RETIRED_EVIDENCE_TABLES = [
  "evidence_records",
  "evidence_groups",
  "evidence_group_members",
  "evidence_events",
  "evidence_doc_watermarks",
  "evidence_capture_runs",
  "evidence_analysis_runs",
  "evidence_group_links",
] as const;

const tempDirs: string[] = [];
const closeCallbacks: Array<() => void> = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v310-retired-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "note.md"), "# Note\n\nhello\n", "utf8");
  return dir;
}

afterEach(() => {
  while (closeCallbacks.length > 0) {
    closeCallbacks.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      rmSyncWithRetry(dir, { recursive: true, force: true });
    }
  }
});

describe("v3.10 W1 整链退役回归", () => {
  it("creates fresh collab.sqlite without retired v3.7 evidence tables", () => {
    const vaultDir = makeVault();
    const collab = CollabSqliteEngine.open(vaultDir);
    closeCallbacks.push(() => collab.close());

    const rows = collab.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(rows.map((r) => r.name));
    for (const retired of RETIRED_EVIDENCE_TABLES) {
      expect(tableNames.has(retired)).toBe(false);
    }
  });

  it("returns 404 for retired evidence and semantic compile routes", async () => {
    const vaultDir = makeVault();
    const { app, services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    closeCallbacks.push(() => {
      services.vectors.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    });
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
