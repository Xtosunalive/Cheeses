import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createLibraryRuntime } from "../../src/boot/library-runtime.js";
import { acquireLibraryLock, rmSyncWithRetry } from "../../src/core/fs-retry.js";
import { VectorsSqliteEngine } from "../../src/core/vectors-sqlite-ops.js";
import { tryServeWebAsset } from "../../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      rmSyncWithRetry(dir, { recursive: true, force: true });
    }
  }
});

describe("PR-2 runtime reliability, single-port static web & vector matrix cache", () => {
  it("enforces cross-process library lock and auto-recovers stale locks", () => {
    const vaultDir = makeTempDir("cheeses-lock-");
    fs.writeFileSync(path.join(vaultDir, "sample.md"), "# Sample\n", "utf8");

    const lock1 = acquireLibraryLock(vaultDir);
    expect(fs.existsSync(lock1.lockPath)).toBe(true);

    try {
      acquireLibraryLock(vaultDir);
      expect.unreachable("should reject concurrent lock");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(409);
      expect((err as CheesesError).code).toBe("LIBRARY_CONFLICT");
    }

    lock1.release();
    expect(fs.existsSync(lock1.lockPath)).toBe(false);

    fs.mkdirSync(path.join(vaultDir, ".cheeses"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, ".cheeses", "server.lock"),
      JSON.stringify({
        pid: 99999999,
        hostname: os.hostname(),
        started_at: new Date(0).toISOString(),
        token: "stale-token",
      }),
      "utf8",
    );
    const lock2 = acquireLibraryLock(vaultDir);
    expect(fs.existsSync(lock2.lockPath)).toBe(true);
    lock2.release();

    const rt = createLibraryRuntime(vaultDir, { watcherEnabled: false, lockLibrary: true });
    try {
      expect(() => acquireLibraryLock(vaultDir)).toThrowError(CheesesError);
    } finally {
      rt.services.vectors.close();
      if ("close" in rt.services.store && typeof rt.services.store.close === "function") {
        rt.services.store.close();
      }
      rt.services.collab.close();
      rt.releaseLock();
    }
    const lock3 = acquireLibraryLock(vaultDir);
    lock3.release();
  });

  it("caches flat vector matrix in memory and invalidates on upsert/delete", () => {
    const vaultDir = makeTempDir("cheeses-vec-");
    const engine = VectorsSqliteEngine.open(vaultDir);
    engine.upsertEmbeddings([
      {
        passageId: "p1",
        documentId: "d1",
        contentHash: "h1",
        passageHash: "ph1",
        modelId: "test-embed",
        vector: new Float32Array([1, 0, 0]),
      },
      {
        passageId: "p2",
        documentId: "d2",
        contentHash: "h2",
        passageHash: "ph2",
        modelId: "test-embed",
        vector: new Float32Array([0, 1, 0]),
      },
    ]);

    const first = engine.searchTopK(new Float32Array([1, 0, 0]), "test-embed", 5, 0.5);
    const second = engine.searchTopK(new Float32Array([1, 0, 0]), "test-embed", 5, 0.5);
    expect(first.map((h) => h.passage_id)).toEqual(["p1"]);
    expect(second).toEqual(first);

    engine.deleteByDocumentId("d1");
    const afterDelete = engine.searchTopK(new Float32Array([1, 0, 0]), "test-embed", 5, 0.5);
    expect(afterDelete).toEqual([]);
    engine.close();
  });

  it("serves static web assets safely, blocks path traversal, and passes /api and /mcp through", async () => {
    const distDir = makeTempDir("cheeses-web-dist-");
    fs.mkdirSync(path.join(distDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.html"), "<html><body>SPA</body></html>", "utf8");
    fs.writeFileSync(path.join(distDir, "assets", "app.js"), "console.log(1);", "utf8");
    const distReal = fs.realpathSync(distDir);

    // /api and /mcp (including /mcp/*) must pass through (return null)
    expect(tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/api/health"))).toBeNull();
    expect(tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/mcp"))).toBeNull();
    expect(tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/mcp/subpath"))).toBeNull();
    expect(
      tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/", { method: "POST" })),
    ).toBeNull();

    // Missing /assets/* must return 404 (not SPA HTML fallback)
    const missingAsset = tryServeWebAsset(
      distReal,
      new Request("http://127.0.0.1:3100/assets/missing-chunk.js"),
    );
    expect(missingAsset?.status).toBe(404);

    // Encoded traversal must be rejected with 403
    const traversal = tryServeWebAsset(
      distReal,
      new Request("http://127.0.0.1:3100/assets/..%2f..%2fetc/passwd"),
    );
    expect(traversal?.status).toBe(403);

    // Immutable asset serving
    const jsRes = tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/assets/app.js"));
    expect(jsRes?.status).toBe(200);
    expect(jsRes?.headers.get("cache-control")).toContain("immutable");
    expect(jsRes?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await jsRes?.text()).toBe("console.log(1);");

    // SPA route fallback to index.html with no-cache
    const spaRes = tryServeWebAsset(distReal, new Request("http://127.0.0.1:3100/glossary/123"));
    expect(spaRes?.status).toBe(200);
    expect(spaRes?.headers.get("cache-control")).toBe("no-cache");
    expect(await spaRes?.text()).toContain("SPA");
  });
});
