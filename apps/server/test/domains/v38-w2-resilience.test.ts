import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import type { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { VectorsSqliteEngine } from "../../src/core/vectors-sqlite-ops.js";

const tempDirs: string[] = [];
const closeables: Array<() => void | Promise<void>> = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-w2-resilience-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  return dir;
}

async function startMockEmbeddingsServer(
  handler: (body: { input: string[]; model: string }, res: http.ServerResponse) => void,
): Promise<{ baseUrl: string; requests: Array<{ input: string[]; model: string }> }> {
  const requests: Array<{ input: string[]; model: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        input: string[];
        model: string;
      };
      requests.push(parsed);
      handler(parsed, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closeables.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind mock embeddings server");
  }
  return { baseUrl: `http://127.0.0.1:${addr.port}/v1`, requests };
}

afterEach(async () => {
  for (const close of closeables.splice(0).reverse()) {
    await close();
  }
  for (const dir of tempDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

describe("v3.8 W2 review fixes: opt-in switch, batch isolation, minScore, query circuit-breaker", () => {
  it("keeps background indexing and query outbound disabled by default even when embedding slot is configured", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(path.join(vaultDir, "notes/a.md"), "测试默认关闭不外发\n", "utf8");
    const mock = await startMockEmbeddingsServer((body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: body.model,
          data: body.input.map((_, i) => ({ index: i, embedding: [1, 0, 0] })),
        }),
      );
    });

    const { services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    closeables.push(async () => {
      await services.watcher.close();
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    services.ai.updateAiModels({
      overrides: {
        embedding: { base_url: mock.baseUrl, model: "mock-embed", api_key: "sk-1" },
      },
    });
    expect(services.ai.getStatus().embedding_index_enabled).toBe(false);

    const written = await services.embeddingQueue.syncIncremental();
    expect(written).toBe(0);
    expect(mock.requests.length).toBe(0);

    const search = await services.passageRetrieval.search({
      q: "默认关闭",
      limit: 10,
      tutorial_mode: false,
    });
    expect(search.recall_route).toBe("fts_only");
    expect(search.degraded_reason).toBe("embedding_not_enabled");
    expect(mock.requests.length).toBe(0);
  });

  it("isolates failing passages instead of aborting the whole library batch", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(path.join(vaultDir, "notes/ok-1.md"), "正常段落一\n", "utf8");
    fs.writeFileSync(path.join(vaultDir, "notes/bad.md"), "TRIGGER_400 坏段\n", "utf8");
    fs.writeFileSync(path.join(vaultDir, "notes/ok-2.md"), "正常段落二\n", "utf8");

    const mock = await startMockEmbeddingsServer((body, res) => {
      if (body.input.some((text) => text.includes("TRIGGER_400"))) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad input" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: body.model,
          data: body.input.map((_, i) => ({ index: i, embedding: [1, 0, 0] })),
        }),
      );
    });

    const { services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    closeables.push(async () => {
      await services.watcher.close();
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: { base_url: mock.baseUrl, model: "mock-embed", api_key: "sk-1" },
      },
    });

    const written = await services.embeddingQueue.syncIncremental();
    expect(written).toBe(2);
    const stats = services.embeddingQueue.getLastSyncStats();
    expect(stats.written).toBe(2);
    expect(stats.failedCount).toBe(1);
    expect(stats.isolatedPassages).toHaveLength(1);
    expect(stats.isolatedPassages[0]!.reason).toContain("400");
    expect(services.ai.getStatus().embedding_isolated_count).toBe(1);

    // b. 第二次扫描：持久隔离的毒段不再重发（0 次新增请求）
    const requestsBeforeSecondScan = mock.requests.length;
    const secondWritten = await services.embeddingQueue.syncIncremental();
    expect(secondWritten).toBe(0);
    expect(mock.requests.length).toBe(requestsBeforeSecondScan);
  });

  it("aborts background round immediately on 500 endpoint-wide failure without 22x fan-out", async () => {
    const vaultDir = makeVault();
    for (let i = 1; i <= 20; i += 1) {
      fs.writeFileSync(path.join(vaultDir, `notes/doc-${i}.md`), `整库故障测试段落 ${i}\n`, "utf8");
    }
    const mock = await startMockEmbeddingsServer((_body, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "server down" } }));
    });

    const { services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    closeables.push(async () => {
      await services.watcher.close();
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: { base_url: mock.baseUrl, model: "mock-embed", api_key: "sk-1" },
      },
    });

    await vi.waitFor(() => {
      expect(services.ai.getStatus().embedding_syncing).toBe(false);
    });
    expect(mock.requests.length).toBe(1);
    expect(services.ai.getStatus().embedding_last_error).toContain("500");
    expect(services.ai.getStatus().embedding_isolated_count).toBe(0);
    expect(services.vectors.countEmbeddings("mock-embed")).toBe(0);
  });

  it("filters weak positive cosine matches below minScore threshold (0.25)", () => {
    const vaultDir = makeVault();
    const vectors = VectorsSqliteEngine.open(vaultDir);
    closeables.push(() => vectors.close());

    vectors.upsertEmbeddings([
      {
        passageId: "p-strong",
        documentId: "d-1",
        contentHash: "h1",
        passageHash: "p1",
        modelId: "m1",
        vector: new Float32Array([0.9, 0.43589, 0]),
      },
      {
        passageId: "p-weak-noise",
        documentId: "d-2",
        contentHash: "h2",
        passageHash: "p2",
        modelId: "m1",
        vector: new Float32Array([0.1, 0.994987, 0]),
      },
    ]);

    const hits = vectors.searchTopK(new Float32Array([1, 0, 0]), "m1", 10);
    expect(hits.map((h) => h.passage_id)).toEqual(["p-strong"]);
  });

  it("enters short cooldown after query timeout so stalled endpoints do not hang subsequent searches", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(path.join(vaultDir, "notes/a.md"), "熔断测试笔记\n", "utf8");
    let requestCount = 0;
    const stalledServer = http.createServer((_req, _res) => {
      requestCount += 1;
      // Intentionally never respond to trigger query timeout
    });
    await new Promise<void>((resolve) => stalledServer.listen(0, "127.0.0.1", resolve));
    closeables.push(
      () =>
        new Promise<void>((resolve) => {
          stalledServer.closeAllConnections?.();
          stalledServer.close(() => resolve());
        }),
    );
    const addr = stalledServer.address();
    if (!addr || typeof addr === "string") throw new Error("bind failed");

    const prevTimeout = process.env.CHEESES_EMBEDDING_QUERY_TIMEOUT_MS;
    const prevCooldown = process.env.CHEESES_EMBEDDING_QUERY_COOLDOWN_MS;
    process.env.CHEESES_EMBEDDING_QUERY_TIMEOUT_MS = "120";
    process.env.CHEESES_EMBEDDING_QUERY_COOLDOWN_MS = "10000";

    try {
      const { services } = createApp({
        libraryRealDir: vaultDir,
        authMode: "disabled_local_only",
        watcherEnabled: false,
      });
      services.ai.updateAiModels({ embedding_index_enabled: true });
      await services.system.initializeOnBoot();
      closeables.push(async () => {
        await services.watcher.close();
        services.embeddingQueue.dispose();
        (services.store as SqliteFtsReadModelStore).close();
      });

      services.ai.updateAiModels({
        overrides: {
          embedding: {
            base_url: `http://127.0.0.1:${addr.port}/v1`,
            model: "mock-embed",
            api_key: "sk-1",
          },
        },
      });

      const first = await services.passageRetrieval.search({
        q: "熔断测试",
        limit: 10,
        tutorial_mode: false,
      });
      expect(first.recall_route).toBe("fts_only");
      expect(first.degraded_reason).toBe("embedding_endpoint_timeout");
      expect(requestCount).toBe(1);

      const started = Date.now();
      const second = await services.passageRetrieval.search({
        q: "熔断测试",
        limit: 10,
        tutorial_mode: false,
      });
      expect(Date.now() - started).toBeLessThan(80);
      expect(second.recall_route).toBe("fts_only");
      expect(second.degraded_reason).toBe("embedding_endpoint_timeout");
      expect(requestCount).toBe(1);
    } finally {
      if (prevTimeout === undefined)
        Reflect.deleteProperty(process.env, "CHEESES_EMBEDDING_QUERY_TIMEOUT_MS");
      else process.env.CHEESES_EMBEDDING_QUERY_TIMEOUT_MS = prevTimeout;
      if (prevCooldown === undefined)
        Reflect.deleteProperty(process.env, "CHEESES_EMBEDDING_QUERY_COOLDOWN_MS");
      else process.env.CHEESES_EMBEDDING_QUERY_COOLDOWN_MS = prevCooldown;
    }
  });
});
