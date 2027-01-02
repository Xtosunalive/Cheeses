import { LocalModelProbeResponseSchema } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import { probeLocalModels } from "../../../src/domains/ai/local-probe.js";

describe("probeLocalModels (AC-R9-18)", () => {
  it("并发探测 Ollama 与 LM Studio，正确分类、标注推荐、去重并排序", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, init });
      if (url === "http://127.0.0.1:11434/api/tags") {
        return new Response(
          JSON.stringify({
            models: [
              { name: "bge-m3:latest", size: 1_200_000_000 },
              { name: "qwen2.5:7b", size: 4_700_000_000 },
              { name: "qwen2.5:7b", size: 4_700_000_000 },
              { name: "custom-embed-v1", size: 300_000_000 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "http://127.0.0.1:1234/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "nomic-embed-text:latest" },
              { id: "llama-3.2-3b" },
              { id: "deepseek-r1:8b" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const result = await probeLocalModels({ fetchImpl: fetchMock, env: {} });
    const parsed = LocalModelProbeResponseSchema.parse(result);

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.init?.method).toBe("GET");
      expect(call.init?.redirect).toBe("error");
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }

    expect(parsed.providers).toEqual([
      { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", reachable: true },
      { provider: "lmstudio", base_url: "http://127.0.0.1:1234/v1", reachable: true },
    ]);

    // 排序：chat 在前（按 provider + model 字典序），embedding 在后（recommended 优先）
    expect(parsed.models.map((m) => `${m.provider}:${m.model}:${m.kind}`)).toEqual([
      "lmstudio:deepseek-r1:8b:chat",
      "lmstudio:llama-3.2-3b:chat",
      "ollama:qwen2.5:7b:chat",
      "lmstudio:nomic-embed-text:latest:embedding",
      "ollama:bge-m3:latest:embedding",
      "ollama:custom-embed-v1:embedding",
    ]);

    expect(parsed.models.find((m) => m.model === "bge-m3:latest")).toMatchObject({
      recommended: true,
      size_bytes: 1_200_000_000,
    });
    expect(parsed.models.find((m) => m.model === "nomic-embed-text:latest")).toMatchObject({
      recommended: true,
    });
  });

  it("识别所有约定的向量模型关键词", async () => {
    const embeddingNames = [
      "my-embed-model",
      "bge-large-zh",
      "bge:v1",
      "e5-large-v2",
      "gte-small",
      "all-MiniLM-L6-v2",
      "jina-embeddings-v2",
      "m3e-base",
      "text-embedding-3-small",
      "snowflake-arctic-embed:latest",
      "nomic-embed-text",
      "mxbai-embed-large",
      "qwen3-embedding:0.6b",
    ];
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: embeddingNames.map((name) => ({ name })) }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const result = await probeLocalModels({ fetchImpl: fetchMock, env: {} });
    expect(result.models).toHaveLength(embeddingNames.length);
    expect(result.models.every((m) => m.kind === "embedding")).toBe(true);
  });

  it("支持端口覆盖、'0' 禁用零网络请求以及非法端口回退默认", async () => {
    const requestedUrls: string[] = [];
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      requestedUrls.push(typeof input === "string" ? input : input.toString());
      return new Response(JSON.stringify({ models: [], data: [] }), { status: 200 });
    });

    // '0' 禁用 Ollama（含空白裁切），有效端口覆盖 LM Studio
    const res1 = await probeLocalModels({
      fetchImpl: fetchMock,
      env: { CHEESES_LOCAL_OLLAMA_PORT: " 0 ", CHEESES_LOCAL_LMSTUDIO_PORT: " 23456 " },
    });
    expect(requestedUrls).toEqual(["http://127.0.0.1:23456/v1/models"]);
    expect(res1.providers).toEqual([
      { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", reachable: false },
      { provider: "lmstudio", base_url: "http://127.0.0.1:23456/v1", reachable: true },
    ]);

    // CHEESES_BLOCK_PRIVATE_AI_ENDPOINTS=true 时跳过回环探测，零网络请求
    requestedUrls.length = 0;
    const resBlocked = await probeLocalModels({
      fetchImpl: fetchMock,
      env: {
        CHEESES_BLOCK_PRIVATE_AI_ENDPOINTS: "true",
        CHEESES_LOCAL_OLLAMA_PORT: "11434",
        CHEESES_LOCAL_LMSTUDIO_PORT: "1234",
      },
    });
    expect(requestedUrls).toEqual([]);
    expect(resBlocked.providers.every((p) => !p.reachable)).toBe(true);
    expect(resBlocked.models).toEqual([]);

    // 非法端口值回退默认端口
    requestedUrls.length = 0;
    await probeLocalModels({
      fetchImpl: fetchMock,
      env: { CHEESES_LOCAL_OLLAMA_PORT: "70000", CHEESES_LOCAL_LMSTUDIO_PORT: "abc" },
    });
    expect(requestedUrls).toEqual([
      "http://127.0.0.1:11434/api/tags",
      "http://127.0.0.1:1234/v1/models",
    ]);
  });

  it("连接异常、非 200、坏 JSON 与超大响应体均平滑降级为 reachable: false", async () => {
    const hugeBody = JSON.stringify({ data: [{ id: "x".repeat(300 * 1024) }] });
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/tags")) {
        throw new Error("ECONNREFUSED");
      }
      return new Response(hugeBody, { status: 200 });
    });

    const res1 = await probeLocalModels({ fetchImpl: fetchMock, env: {} });
    expect(res1.providers.every((p) => !p.reachable)).toBe(true);
    expect(res1.models).toEqual([]);

    const badJsonFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/tags")) {
        return new Response("not-json{", { status: 200 });
      }
      return new Response("bad gateway", { status: 502 });
    });

    const res2 = await probeLocalModels({ fetchImpl: badJsonFetch, env: {} });
    expect(res2.providers.every((p) => !p.reachable)).toBe(true);
    expect(res2.models).toEqual([]);
  });
});
