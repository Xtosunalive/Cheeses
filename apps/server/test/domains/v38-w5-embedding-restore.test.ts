import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { API_PATHS, AiStatusResponseSchema } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import type { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { VectorsSummaryOps } from "../../src/core/vectors-summary-ops.js";

const cleanups: Array<{ dir: string; close: () => Promise<void> | void }> = [];

afterEach(async () => {
  for (const item of cleanups.splice(0).reverse()) {
    try {
      await item.close();
    } catch {
      // ignore cleanup error
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

async function startMockEmbeddingsServer(): Promise<{
  baseUrl: string;
  getCallCount: () => number;
  close: () => Promise<void>;
}> {
  let callCount = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      callCount += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        model: string;
        input: string[];
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: body.model,
          data: body.input.map((_, index) => ({
            index,
            embedding: [0.8, 0.6, 0.0],
          })),
          usage: { prompt_tokens: body.input.length * 4 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind mock embeddings server");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    getCallCount: () => callCount,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function waitForIndexedStatus(
  app: ReturnType<typeof createApp>["app"],
  timeoutMs = 5000,
): Promise<ReturnType<typeof AiStatusResponseSchema.parse>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.request(API_PATHS.AI_STATUS);
    expect(res.status).toBe(200);
    const parsed = AiStatusResponseSchema.parse(await res.json());
    if (parsed.embedding_syncing === false && (parsed.embedding_indexed_count ?? 0) > 0) {
      return parsed;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for background embedding sync to complete");
}

function countTable(
  db: { prepare: (sql: string) => { get: () => unknown } },
  table: string,
): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

describe("v3.8 W5 embedding immediate trigger & backup restore cache clear", () => {
  it("triggers incremental vector indexing immediately on PATCH /api/settings/ai-models and supports re-trigger when already enabled", async () => {
    const mock = await startMockEmbeddingsServer();
    const vault = createTempVault("cheeses-w5-emb-trigger-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes/guide.md"),
      "# 指南\n\n第一段用于测试开启向量索引后立即异步构建。\n\n第二段用于测试再次提交立即更新。\n",
      "utf8",
    );

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    cleanups.push({
      dir: vault.realDir,
      close: async () => {
        await mock.close();
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        (services.store as SqliteFtsReadModelStore).close();
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
    expect(scanRes.status).toBe(200);

    // 配置模型但保持开关关闭：零向量、零出网
    const initPatch = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedding_index_enabled: false,
        overrides: {
          embedding: { base_url: mock.baseUrl, model: "mock-embed", api_key: "" },
        },
      }),
    });
    expect(initPatch.status).toBe(200);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBe(0);
    expect(mock.getCallCount()).toBe(0);

    // 仅调 PATCH /api/settings/ai-models 开启开关（不调 /api/library/scan）
    const enablePatch = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ embedding_index_enabled: true }),
    });
    expect(enablePatch.status).toBe(200);

    const statusAfterEnable = await waitForIndexedStatus(app);
    expect(statusAfterEnable.embedding_index_enabled).toBe(true);
    expect(statusAfterEnable.embedding_syncing).toBe(false);
    expect(statusAfterEnable.embedding_indexed_count).toBeGreaterThan(0);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBeGreaterThan(0);
    expect(mock.getCallCount()).toBeGreaterThanOrEqual(1);

    // 删除向量行后再次提交 embedding_index_enabled: true（模拟「立即更新」）
    services.vectors.deleteAllEmbeddings();
    expect(countTable(services.vectors.db, "passage_embeddings")).toBe(0);

    const statusAfterDelete = AiStatusResponseSchema.parse(
      await (await app.request(API_PATHS.AI_STATUS)).json(),
    );
    expect(statusAfterDelete.embedding_indexed_count).toBe(0);

    const reTriggerPatch = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ embedding_index_enabled: true }),
    });
    expect(reTriggerPatch.status).toBe(200);

    const statusAfterReTrigger = await waitForIndexedStatus(app);
    expect(statusAfterReTrigger.embedding_syncing).toBe(false);
    expect(statusAfterReTrigger.embedding_indexed_count).toBeGreaterThan(0);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBeGreaterThan(0);
  });

  it("clears all embeddings, isolated rows, and summaries on backup restore even when document_id stays identical, without calling model", async () => {
    const mock = await startMockEmbeddingsServer();
    const vault = createTempVault("cheeses-w5-restore-clear-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes/restore-target.md"),
      "# 恢复测试\n\n同 document_id 下的派生向量与摘要必须在恢复后全量清空。\n",
      "utf8",
    );

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    cleanups.push({
      dir: vault.realDir,
      close: async () => {
        await mock.close();
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        (services.store as SqliteFtsReadModelStore).close();
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
    expect(scanRes.status).toBe(200);
    const passages = [...services.store.passages!.iterateAll()];
    expect(passages.length).toBeGreaterThan(0);
    const targetPassage = passages[0]!;
    const docIdBefore = targetPassage.document_id;

    // 导出备份包
    const exportRes = await app.request(API_PATHS.BACKUP_EXPORT, { method: "POST" });
    expect(exportRes.status).toBe(200);
    const archiveSha = exportRes.headers.get("X-Archive-Sha256");
    expect(archiveSha).toMatch(/^[0-9a-f]{64}$/);
    const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

    // 开启向量并构建，同时写入一条坏段隔离记录与一条摘要缓存
    const enableRes = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedding_index_enabled: true,
        overrides: {
          embedding: { base_url: mock.baseUrl, model: "mock-embed", api_key: "" },
        },
      }),
    });
    expect(enableRes.status).toBe(200);
    await waitForIndexedStatus(app);

    services.vectors.upsertIsolatedPassage({
      passageId: "iso-passage-1",
      documentId: docIdBefore,
      passageHash: "iso-hash-1",
      modelId: "mock-embed",
      reason: "simulated 400",
    });
    const summaryOps = new VectorsSummaryOps(services.vectors);
    summaryOps.upsertSummary({
      passageId: targetPassage.passage_id,
      documentId: docIdBefore,
      contentHash: "content-hash-1",
      passageHash: targetPassage.passage_hash,
      startLine: targetPassage.start_line,
      endLine: targetPassage.end_line,
      modelId: "mock-summary",
      promptVer: "v1",
      piiPolicyHash: "pii-1",
      l0Text: "旧摘要内容",
      l1Facts: ["旧事实"],
      status: "ready",
    });

    expect(countTable(services.vectors.db, "passage_embeddings")).toBeGreaterThan(0);
    expect(countTable(services.vectors.db, "embedding_isolated_passages")).toBeGreaterThan(0);
    expect(countTable(services.vectors.db, "passage_summaries")).toBeGreaterThan(0);

    const callsBeforeRestore = mock.getCallCount();

    // 调真实恢复接口恢复同一库
    const restoreRes = await app.request(
      `${API_PATHS.BACKUP_RESTORE_RUN}?archive_sha256=${encodeURIComponent(archiveSha!)}`,
      {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: archiveBytes,
      },
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as { restored: boolean };
    expect(restoreBody.restored).toBe(true);

    // 验证 document_id 保持不变，但派生缓存全部清零
    expect(services.store.documentsById.has(docIdBefore)).toBe(true);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBe(0);
    expect(countTable(services.vectors.db, "embedding_isolated_passages")).toBe(0);
    expect(countTable(services.vectors.db, "passage_summaries")).toBe(0);

    const statusAfterRestore = AiStatusResponseSchema.parse(
      await (await app.request(API_PATHS.AI_STATUS)).json(),
    );
    expect(statusAfterRestore.embedding_indexed_count).toBe(0);
    expect(statusAfterRestore.embedding_isolated_count).toBe(0);
    expect(statusAfterRestore.embedding_last_error).toBeNull();

    // 等待异步周期，确认恢复期间/恢复后绝不自动偷跑模型
    await new Promise((r) => setTimeout(r, 100));
    await services.summaryQueue.waitForIdle();
    expect(mock.getCallCount() - callsBeforeRestore).toBe(0);
  });

  it("drops in-flight embedding writes and aborts remaining batches when clearAllEmbeddings() is called mid-sync", async () => {
    let callCount = 0;
    let markFirstBatchArrived!: () => void;
    const firstBatchArrived = new Promise<void>((resolve) => {
      markFirstBatchArrived = resolve;
    });
    let releaseFirstBatch!: () => void;
    const firstBatchGate = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve;
    });

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        callCount += 1;
        const currentCall = callCount;
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          model: string;
          input: string[];
        };
        if (currentCall === 1) {
          markFirstBatchArrived();
          await firstBatchGate;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: body.model,
            data: body.input.map((_, index) => ({
              index,
              embedding: [0.8, 0.6, 0.0],
            })),
            usage: { prompt_tokens: body.input.length * 4 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind deferred mock embeddings server");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

    const vault = createTempVault("cheeses-w5-inflight-clear-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    for (let i = 1; i <= 20; i += 1) {
      fs.writeFileSync(
        path.join(vault.realDir, `notes/race-${String(i).padStart(2, "0")}.md`),
        `# 文档 ${i}\n\n第 ${i} 篇用于验证在途向量同步遇 clearAllEmbeddings 零回写。\n`,
        "utf8",
      );
    }

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    cleanups.push({
      dir: vault.realDir,
      close: async () => {
        releaseFirstBatch();
        await new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        });
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        (services.store as SqliteFtsReadModelStore).close();
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
    expect(scanRes.status).toBe(200);
    expect([...services.store.passages!.iterateAll()].length).toBeGreaterThan(16);

    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: { base_url: baseUrl, model: "mock-embed", api_key: "" },
      },
    });

    const syncPromise = services.embeddingQueue.syncIncremental();
    await firstBatchArrived;
    expect(callCount).toBe(1);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBe(0);

    // 在途响应未返回时模拟备份恢复清旧
    services.embeddingQueue.clearAllEmbeddings();
    releaseFirstBatch();

    const written = await syncPromise;
    expect(written).toBe(0);
    expect(countTable(services.vectors.db, "passage_embeddings")).toBe(0);
    expect(callCount).toBe(1);
    expect(services.embeddingQueue.getLastSyncStats().lastError).toBeNull();
  });
});
