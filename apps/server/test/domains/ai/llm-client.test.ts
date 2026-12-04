import http from "node:http";
import type { AddressInfo } from "node:net";
import { CheesesError } from "@cheeses/shared";
import type { AiModelSlot } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildChatCompletionBody, callChatCompletion } from "../../../src/domains/ai/llm-client.js";

/**
 * 极薄 OpenAI-Compatible 客户端镜像单测（ADR-051）：node:http 起本机回环 ephemeral
 * 服务实测 成功 / 非 2xx→502 / 重定向被拒→502 / 超时→504 / 连接失败→503，
 * 并断言 Bearer 头与请求体形态（0 mock 依赖）。
 */

function makeSlot(baseUrl: string): AiModelSlot {
  return {
    task: "discovery",
    base_url: baseUrl,
    model: "test-model",
    api_key_var: "CHEESES_TEST_LLM_KEY",
    api_key_configured: true,
    enabled: true,
  };
}

/** 起一个 127.0.0.1 ephemeral 服务；handler 返回后自动以 JSON 回包（可指定延迟）。 */
async function startEphemeralServer(
  handler: (req: http.IncomingMessage, body: string) => Promise<{ status: number; body: unknown }>,
): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
  lastAuth: () => string;
  lastBody: () => string;
}> {
  let lastAuthorization = "";
  let lastRawBody = "";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      lastAuthorization = req.headers.authorization ?? "";
      lastRawBody = Buffer.concat(chunks).toString("utf8");
      const { status, body } = await handler(req, lastRawBody);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    lastAuth: () => lastAuthorization,
    lastBody: () => lastRawBody,
  };
}

/** 找一个当前未监听的回环端口（连接必然被拒 → 503 路径）。 */
async function findClosedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const openServers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    await server.close();
  }
});

describe("callChatCompletion（原生 fetch 极薄客户端）", () => {
  it("成功路径：携带 Bearer 密钥与 JSON 请求体，解析 content/model/tokens/finish_reason", async () => {
    const server = await startEphemeralServer(async () => ({
      status: 200,
      body: {
        model: "echo-model",
        choices: [
          { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      },
    }));
    openServers.push(server);

    const result = await callChatCompletion({
      slot: makeSlot(server.baseUrl),
      apiKey: "sk-test-echo-key-000000",
      messages: [{ role: "user", content: "连通测试" }],
      timeoutMs: 5000,
    });
    expect(result.content).toBe("OK");
    expect(result.provider).toBe(new URL(server.baseUrl).host);
    expect(result.response_model).toBe("echo-model");
    expect(result.request_model).toBe("test-model");
    expect(result.input_tokens).toBe(7);
    expect(result.output_tokens).toBe(3);
    expect(result.finish_reason).toBe("stop");
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
    expect(server.lastAuth()).toBe("Bearer sk-test-echo-key-000000");
    const sentBody = JSON.parse(server.lastBody()) as { model: string; messages: unknown[] };
    expect(sentBody.model).toBe("test-model");
    expect(sentBody.messages).toHaveLength(1);
  });

  it("HTTP 非 2xx → 502 AI_ENDPOINT_ERROR（绝不静默回落）", async () => {
    const server = await startEphemeralServer(async () => ({
      status: 401,
      body: { error: { message: "invalid api key" } },
    }));
    openServers.push(server);

    let thrown: unknown = null;
    await callChatCompletion({
      slot: makeSlot(server.baseUrl),
      apiKey: "bad-key",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    }).catch((err) => {
      thrown = err;
    });
    expect(thrown).toBeInstanceOf(CheesesError);
    const error = thrown as CheesesError;
    expect(error.status).toBe(502);
    expect(error.code).toBe("AI_ENDPOINT_ERROR");
  });

  it("重定向被拒（redirect: error 防 SSRF）→ 502 AI_ENDPOINT_ERROR", async () => {
    const server = await startEphemeralServer(async () => ({
      status: 302,
      body: { location: "http://example.com/evil" },
    }));
    openServers.push(server);

    let thrown: unknown = null;
    await callChatCompletion({
      slot: makeSlot(server.baseUrl),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    }).catch((err) => {
      thrown = err;
    });
    expect((thrown as CheesesError).status).toBe(502);
    expect((thrown as CheesesError).code).toBe("AI_ENDPOINT_ERROR");
    expect((thrown as CheesesError).message).toContain("重定向");
  });

  it("超时 → 504 AI_ENDPOINT_TIMEOUT（AbortSignal 生效）", async () => {
    const server = await startEphemeralServer(
      async () =>
        new Promise<{ status: number; body: unknown }>((resolve) => {
          setTimeout(() => resolve({ status: 200, body: { choices: [] } }), 2000);
        }),
    );
    openServers.push(server);

    let thrown: unknown = null;
    await callChatCompletion({
      slot: makeSlot(server.baseUrl),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 100,
    }).catch((err) => {
      thrown = err;
    });
    expect((thrown as CheesesError).status).toBe(504);
    expect((thrown as CheesesError).code).toBe("AI_ENDPOINT_TIMEOUT");
  });

  it("连接失败 → 503 AI_ENDPOINT_UNREACHABLE", async () => {
    const closedPort = await findClosedPort();
    let thrown: unknown = null;
    await callChatCompletion({
      slot: makeSlot(`http://127.0.0.1:${closedPort}/v1`),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    }).catch((err) => {
      thrown = err;
    });
    expect((thrown as CheesesError).status).toBe(503);
    expect((thrown as CheesesError).code).toBe("AI_ENDPOINT_UNREACHABLE");
  });

  it("响应缺 choices 内容 → 502 AI_ENDPOINT_ERROR（坏响应不静默吞掉）", async () => {
    const server = await startEphemeralServer(async () => ({
      status: 200,
      body: { choices: [{ message: {} }] },
    }));
    openServers.push(server);

    let thrown: unknown = null;
    await callChatCompletion({
      slot: makeSlot(server.baseUrl),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    }).catch((err) => {
      thrown = err;
    });
    expect((thrown as CheesesError).status).toBe(502);
    expect((thrown as CheesesError).code).toBe("AI_ENDPOINT_ERROR");
  });

  it("兼容分片数组 content、推理模型 reasoning_content、末尾自带 /chat/completions 与 HTTP 200 包裹错误", async () => {
    // 1. 分片数组 content + base_url 自带 /chat/completions 不重复拼接
    let capturedPath = "";
    const partsServer = await startEphemeralServer(async (req) => {
      capturedPath = req.url ?? "";
      return {
        status: 200,
        body: {
          model: "gemini-compat",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: [{ type: "text", text: "OK" }] },
              finish_reason: "stop",
            },
          ],
        },
      };
    });
    openServers.push(partsServer);
    const partsRes = await callChatCompletion({
      slot: makeSlot(`${partsServer.baseUrl}/chat/completions`),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    });
    expect(partsRes.content).toBe("OK");
    expect(capturedPath).toBe("/v1/chat/completions");

    // 2. 推理模型 content=null 且文本在 reasoning_content
    const reasoningServer = await startEphemeralServer(async () => ({
      status: 200,
      body: {
        model: "deepseek-reasoner",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: null, reasoning_content: "OK" },
            finish_reason: "stop",
          },
        ],
      },
    }));
    openServers.push(reasoningServer);
    const reasoningRes = await callChatCompletion({
      slot: makeSlot(reasoningServer.baseUrl),
      apiKey: "k",
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 5000,
    });
    expect(reasoningRes.content).toBe("OK");

    // 3. HTTP 200 包裹 error 对象 → 直接透出真实错误消息
    const wrappedErrServer = await startEphemeralServer(async () => ({
      status: 200,
      body: { error: { message: "model quota exceeded" } },
    }));
    openServers.push(wrappedErrServer);
    await expect(
      callChatCompletion({
        slot: makeSlot(wrappedErrServer.baseUrl),
        apiKey: "k",
        messages: [{ role: "user", content: "ping" }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("model quota exceeded"),
    });
  });
});

describe("buildChatCompletionBody（智谱推理模型结构化任务 thinking 适配，2026-12-05 M10 验收期实证）", () => {
  it("bigmodel.cn 端点 + 结构化任务 → 注入 thinking disabled（规避 GLM 推理模型超长思考链）", () => {
    const body = buildChatCompletionBody({
      model: "GLM-5.3-Flash",
      messages: [{ role: "user", content: "抽取概念" }],
      responseFormat: { type: "json_object" },
      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    });
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("bigmodel.cn 端点 + 非结构化任务（如综述起草）→ 不注入，保持默认思考行为", () => {
    const body = buildChatCompletionBody({
      model: "GLM-5.3-Flash",
      messages: [{ role: "user", content: "起草综述" }],
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    });
    expect(body.thinking).toBeUndefined();
    expect(body.response_format).toBeUndefined();
  });

  it("其他 OpenAI 兼容端点 + 结构化任务 → 不注入（零影响，防未知字段被严拒）", () => {
    for (const baseUrl of [
      "https://api.openai.com/v1",
      "https://api.deepseek.com/v1",
      "http://127.0.0.1:11434/v1",
    ]) {
      const body = buildChatCompletionBody({
        model: "any-model",
        messages: [{ role: "user", content: "抽取概念" }],
        responseFormat: { type: "json_object" },
        baseUrl,
      });
      expect(body.thinking).toBeUndefined();
      expect(body.response_format).toEqual({ type: "json_object" });
    }
  });

  it("127.0.0.1 本地端点（本地小模型）→ 不注入", () => {
    const body = buildChatCompletionBody({
      model: "qwen3",
      messages: [{ role: "user", content: "抽取概念" }],
      responseFormat: { type: "json_object" },
      baseUrl: "http://127.0.0.1:8000/v1",
    });
    expect(body.thinking).toBeUndefined();
  });
});
