import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { prepareIndexForOpen } from "../../src/core/sqlite-health.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.8 W1 整链退役验证（ADR-123）：
 * 1. 旧库含残留旧表（synonym_clusters / pending_relations / wiki_drafts /
 *    discovery_jobs / discovery_chunk_cache）启动自检容错，不误判损坏；
 * 2. 所有已退役路由（/api/ai/discovery/*、/api/ai/wiki/*、/api/concepts/:id/wiki-apply、
 *    /api/concepts/clusters/*、/api/relations/pending*、/api/assist/*）均返回 404。
 */

const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
});

describe("v3.8 W1 整链退役回归（ADR-123）", () => {
  it("tolerates legacy retired tables in .cheeses/index.sqlite without misdiagnosing corruption", () => {
    const vault = createTempVault("cheeses-v38-w1-legacy-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    store.close();

    const indexPath = path.join(vault.realDir, ".cheeses", "index.sqlite");
    const raw = new Database(indexPath);
    try {
      raw.exec(`
        CREATE TABLE IF NOT EXISTS synonym_clusters (cluster_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS pending_relations (pending_rel_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS wiki_drafts (draft_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS discovery_jobs (job_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS discovery_chunk_cache (doc_hash TEXT PRIMARY KEY);
        INSERT INTO synonym_clusters (cluster_id) VALUES ('legacy-cl-1');
        INSERT INTO wiki_drafts (draft_id) VALUES ('legacy-wd-1');
      `);
    } finally {
      raw.close();
    }

    expect(prepareIndexForOpen(indexPath)).toBe(true);

    const reopened = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(reopened);
    expect(fs.existsSync(indexPath)).toBe(true);
    const checkDb = new Database(indexPath, { readonly: true });
    try {
      const legacyRow = checkDb
        .prepare("SELECT cluster_id FROM synonym_clusters WHERE cluster_id = 'legacy-cl-1'")
        .get() as { cluster_id: string } | undefined;
      expect(legacyRow?.cluster_id).toBe("legacy-cl-1");
    } finally {
      checkDb.close();
    }
  });

  it("returns 404 for all retired ai.discovery, ai.wiki, and assist.governance routes", async () => {
    const vault = createTempVault("cheeses-v38-w1-404-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const retiredRequests: Array<readonly [string, string]> = [
        ["POST", "/api/ai/discovery/run"],
        ["POST", "/api/ai/discovery/jobs"],
        ["GET", "/api/ai/discovery/jobs"],
        ["GET", "/api/ai/discovery/jobs/job-1"],
        ["POST", "/api/ai/wiki/draft"],
        ["DELETE", "/api/ai/wiki/draft/c-1"],
        ["POST", "/api/concepts/c-1/wiki-apply"],
        ["POST", "/api/concepts/clusters/cl-1/accept"],
        ["POST", "/api/concepts/clusters/cl-1/split"],
        ["GET", "/api/relations/pending"],
        ["POST", "/api/relations/pending/pr-1/confirm"],
        ["POST", "/api/relations/pending/pr-1/reject"],
        ["GET", "/api/assist/dedupe"],
        ["POST", "/api/assist/dedupe/accept"],
        ["GET", "/api/assist/relations/suggestions"],
        ["GET", "/api/assist/cleanup"],
        ["GET", "/api/assist/graph/components"],
        ["GET", "/api/assist/graph/far-cluster-hints"],
        ["GET", "/api/assist/concept-group-summaries"],
        ["PATCH", "/api/settings/ai-preferences"],
      ];

      for (const [method, url] of retiredRequests) {
        const res = await app.request(url, {
          method,
          ...(method === "POST" || method === "PATCH"
            ? { headers: { "content-type": "application/json" }, body: "{}" }
            : {}),
        });
        expect(res.status, `${method} ${url}`).toBe(404);
      }
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });
});
