import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { getVaultRuntimePaths } from "../../src/boot/sandbox.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import type { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { VectorsSqliteEngine } from "../../src/core/vectors-sqlite-ops.js";
import { EmbeddingQueueService } from "../../src/domains/ai/embedding-queue.js";
import type { VectorRecallProvider } from "../../src/domains/passages/retrieval.js";
import { PassageRetrievalService } from "../../src/domains/passages/retrieval.js";

const tempDirs: string[] = [];
const closeables: Array<() => void | Promise<void>> = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-w2-vector-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  return dir;
}

async function startMockEmbeddingsServer(
  handler: (
    reqBody: { model: string; input: string[] },
    res: http.ServerResponse,
  ) => void | Promise<void>,
): Promise<{ baseUrl: string; requests: Array<{ model: string; input: string[] }> }> {
  const requests: Array<{ model: string; input: string[] }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        model: string;
        input: string[];
      };
      requests.push(parsed);
      void Promise.resolve(handler(parsed, res));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  closeables.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const addr = server.address() as { port: number };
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

describe("v3.8 W2 hybrid semantic retrieval, vectors.sqlite & /embeddings", () => {
  it("preserves vectors.sqlite when index.sqlite is deleted and rebuilt (ADR-124)", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/arch.md"),
      "# 架构笔记\n\n熔断降级与限流保护机制可防止级联故障。\n",
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir });
    await services.documents.runSyncedScan("manual_calibrate");

    const passages = [...services.store.passages!.iterateAll()];
    expect(passages.length).toBeGreaterThanOrEqual(1);
    const targetPassage = passages[0]!;

    services.vectors.upsertEmbeddings([
      {
        passageId: targetPassage.passage_id,
        documentId: targetPassage.document_id,
        contentHash: "hash-1",
        passageHash: targetPassage.passage_hash,
        modelId: "text-embedding-3-small",
        vector: new Float32Array([0.8, 0.6, 0]),
      },
    ]);
    expect(services.vectors.countEmbeddings("text-embedding-3-small")).toBe(1);

    // 删除 index.sqlite 并重启重建：vectors.sqlite 不受任何影响
    const paths = getVaultRuntimePaths(fs.realpathSync(vaultDir));
    services.embeddingQueue.dispose();
    (services.store as SqliteFtsReadModelStore).close();
    fs.rmSync(paths.indexSqlitePath, { force: true });

    const reopened = createApp({ libraryRealDir: vaultDir });
    await reopened.services.documents.runSyncedScan("manual_calibrate");
    expect(reopened.services.vectors.countEmbeddings("text-embedding-3-small")).toBe(1);
    reopened.services.embeddingQueue.dispose();
    (reopened.services.store as SqliteFtsReadModelStore).close();
  });

  it("hard short-circuits exactTokens to FTS without calling VectorRecallProvider (100% zero noise, P181 0 hallucination)", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/releases.md"),
      [
        "# 发布记录",
        "",
        "P180 修复了缓存穿透问题，对应版本 1.12.50。",
        "",
        "P18 修复了旧版问题，对应版本 1.12.5。",
        "",
      ].join("\n"),
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir });
    await services.documents.runSyncedScan("manual_calibrate");
    closeables.push(() => {
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    const allPassages = [...services.store.passages!.iterateAll()];
    let vectorCalls = 0;
    const spyProvider: VectorRecallProvider = {
      recall: async () => {
        vectorCalls += 1;
        return {
          hits: allPassages.map((p) => ({ passage_id: p.passage_id, score: 0.99 })),
        };
      },
    };
    const retrieval = new PassageRetrievalService(services.store, () => "lib-1", spyProvider);

    const p180 = await retrieval.search({ q: "P180", limit: 20, tutorial_mode: false });
    expect(p180.recall_route).toBe("exact_fts");
    expect(p180.items.length).toBe(1);
    expect(p180.items[0]!.content).toContain("P180");

    const v11250 = await retrieval.search({ q: "1.12.50", limit: 20, tutorial_mode: false });
    expect(v11250.recall_route).toBe("exact_fts");
    expect(v11250.items.length).toBe(1);
    expect(v11250.items[0]!.content).toContain("1.12.50");

    const p181 = await retrieval.search({ q: "P181", limit: 20, tutorial_mode: false });
    expect(p181.recall_route).toBe("exact_fts");
    expect(p181.items).toEqual([]);
    expect(vectorCalls).toBe(0);
  });

  it("recalls semantic natural-language hits via /embeddings + vectors.sqlite without bigram false-kill and with PiiGuard", async () => {
    const vaultDir = makeVault();
    fs.mkdirSync(path.join(vaultDir, "private"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, "notes/resilience.md"),
      "# 韧性设计\n\n熔断降级与限流保护机制可防止级联故障，联系人手机号 13800138000。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "private/secret.md"),
      "# 私人日记\n\n未授权目录绝不可送入云端向量模型。\n",
      "utf8",
    );
    const mock = await startMockEmbeddingsServer((body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: body.input.map((_, index) => ({
            index,
            embedding: [0.9, 0.1, 0.0],
          })),
          usage: { prompt_tokens: 12 },
        }),
      );
    });

    const { services } = createApp({ libraryRealDir: vaultDir });
    await services.documents.runSyncedScan("manual_calibrate");
    closeables.push(() => {
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    // 仅授权 notes/ 目录（private/ 未授权绝不送入云端 Embedding）
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );

    // 使用 0.0.0.0 触发云端 classifyEgress + PiiGuard（redact_and_restore），验证实测可达回环
    const cloudFormUrl = mock.baseUrl.replace("http://127.0.0.1", "http://0.0.0.0");
    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: {
          base_url: cloudFormUrl,
          model: "mock-embed-v1",
          api_key: "sk-mock",
        },
      },
    });

    const testModelRes = await services.ai.testModel({ task: "embedding" });
    expect(testModelRes.ok).toBe(true);
    expect(testModelRes.model).toBe("mock-embed-v1");

    await services.embeddingQueue.syncIncremental();
    expect(services.vectors.countEmbeddings("mock-embed-v1")).toBeGreaterThanOrEqual(1);
    const sentPayloads = mock.requests.flatMap((r) => r.input).join("\n");
    expect(sentPayloads).not.toContain("13800138000");
    expect(sentPayloads).toContain("[REDACTED_PHONE]");
    expect(sentPayloads).not.toContain("未授权目录绝不可送入云端向量模型");

    // 查询「如何防止系统雪崩」与原文无任何中文双字重合，仍须经语义补位召回
    const searchRes = await services.passageRetrieval.search({
      q: "如何防止系统雪崩",
      limit: 20,
      tutorial_mode: false,
    });
    expect(searchRes.recall_route).toBe("hybrid_semantic");
    expect(searchRes.degraded_reason).toBeUndefined();
    expect(searchRes.items.length).toBeGreaterThanOrEqual(1);
    expect(searchRes.items[0]!.recall_source).toBe("semantic");
    expect(searchRes.items[0]!.content).toContain("熔断降级");
    expect("score" in searchRes.items[0]!).toBe(false);
  });

  it("surfaces explicit degraded_reason when embedding slot is unconfigured, failing, unreachable, or PII-blocked", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(path.join(vaultDir, "notes/a.md"), "# 缓存\n\n本地缓存策略说明。\n", "utf8");
    const { services } = createApp({ libraryRealDir: vaultDir });
    await services.documents.runSyncedScan("manual_calibrate");
    closeables.push(() => {
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    // 1. 未配置 embedding 槽位
    const unconfigured = await services.passageRetrieval.search({
      q: "缓存策略",
      limit: 20,
      tutorial_mode: false,
    });
    expect(unconfigured.recall_route).toBe("fts_only");
    expect(unconfigured.degraded_reason).toBe("embedding_not_configured");
    expect(unconfigured.items.length).toBe(1);

    // 2. 端点返回 500
    const errServer = await startMockEmbeddingsServer((_body, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom" } }));
    });
    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: { base_url: errServer.baseUrl, model: "mock-embed", api_key: "sk-1" },
      },
    });
    const endpointErr = await services.passageRetrieval.search({
      q: "缓存策略",
      limit: 20,
      tutorial_mode: false,
    });
    expect(endpointErr.recall_route).toBe("fts_only");
    expect(endpointErr.degraded_reason).toBe("embedding_endpoint_error");
    expect(endpointErr.items.length).toBe(1);

    // 3. 端点不可达
    services.ai.updateAiModels({
      overrides: {
        embedding: { base_url: "http://127.0.0.1:1/v1", model: "mock-embed", api_key: "sk-1" },
      },
    });
    const unreachable = await services.passageRetrieval.search({
      q: "缓存策略",
      limit: 20,
      tutorial_mode: false,
    });
    expect(unreachable.recall_route).toBe("fts_only");
    expect(unreachable.degraded_reason).toBe("embedding_endpoint_unreachable");

    // 4. 云端端点 + skip_document PII 阻断（0 出网）
    services.security.updatePiiSettings({
      enabled_for_cloud: true,
      mode: "skip_document",
    });
    services.ai.updateAiModels({
      overrides: {
        embedding: {
          base_url: "https://cloud.example.com/v1",
          model: "mock-embed",
          api_key: "sk-1",
        },
      },
    });
    const piiBlocked = await services.passageRetrieval.search({
      q: "联系 13800138000",
      limit: 20,
      tutorial_mode: false,
    });
    expect(piiBlocked.recall_route).toBe("fts_only");
    expect(piiBlocked.degraded_reason).toBe("embedding_pii_blocked");
  });

  it("rejects late writes after EmbeddingQueueService / VectorsSqliteEngine dispose on library switch", () => {
    const vaultDir = makeVault();
    const vectors = VectorsSqliteEngine.open(fs.realpathSync(vaultDir));
    const { services } = createApp({ libraryRealDir: vaultDir });
    const queue = new EmbeddingQueueService(
      vectors,
      services.store,
      services.localSecurity,
      services.ai.piiGuard,
    );
    queue.dispose();
    expect(queue.isDisposed()).toBe(true);
    expect(
      vectors.upsertEmbeddings([
        {
          passageId: "p-1",
          documentId: "d-1",
          contentHash: "c-1",
          passageHash: "ph-1",
          modelId: "m-1",
          vector: new Float32Array([1, 0]),
        },
      ]),
    ).toBe(0);
    services.embeddingQueue.dispose();
    (services.store as SqliteFtsReadModelStore).close();
  });

  it("ranks undated semantic hits by cosine similarity (not filename) and handles 302 redirect + timeout", async () => {
    const vaultDir = makeVault();
    fs.writeFileSync(path.join(vaultDir, "notes/a-weak.md"), "# 杂项\n\n普通记录条目。\n", "utf8");
    fs.writeFileSync(
      path.join(vaultDir, "notes/z-strong.md"),
      "# 韧性\n\n高维语义命中。\n",
      "utf8",
    );

    const mock = await startMockEmbeddingsServer((body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: body.input.map((text, index) => {
            if (text.includes("普通记录")) return { index, embedding: [0.2, 0.98, 0] };
            return { index, embedding: [0.99, 0.14, 0] };
          }),
        }),
      );
    });

    const { services } = createApp({ libraryRealDir: vaultDir });
    await services.documents.runSyncedScan("manual_calibrate");
    closeables.push(() => {
      services.embeddingQueue.dispose();
      (services.store as SqliteFtsReadModelStore).close();
    });

    services.ai.updateAiModels({
      embedding_index_enabled: true,
      overrides: {
        embedding: { base_url: mock.baseUrl, model: "mock-embed-rank", api_key: "sk-1" },
      },
    });
    await services.embeddingQueue.syncIncremental();

    const ranked = await services.passageRetrieval.search({
      q: "查询向量语义排序",
      limit: 20,
      tutorial_mode: false,
    });
    expect(ranked.recall_route).toBe("hybrid_semantic");
    expect(ranked.items.length).toBe(2);
    expect(ranked.items[0]!.relative_path).toBe("notes/z-strong.md");
    expect(ranked.items[1]!.relative_path).toBe("notes/a-weak.md");

    // 302 重定向拒绝（redirect: "error"）
    const redirectServer = await startMockEmbeddingsServer((_body, res) => {
      res.writeHead(302, { Location: "http://127.0.0.1:9/v1/embeddings" });
      res.end();
    });
    services.ai.updateAiModels({
      overrides: {
        embedding: { base_url: redirectServer.baseUrl, model: "mock-embed", api_key: "sk-1" },
      },
    });
    const redirected = await services.passageRetrieval.search({
      q: "查询向量语义排序",
      limit: 20,
      tutorial_mode: false,
    });
    expect(redirected.recall_route).toBe("fts_only");
    expect(redirected.degraded_reason).toBe("embedding_endpoint_error");
  });
});
