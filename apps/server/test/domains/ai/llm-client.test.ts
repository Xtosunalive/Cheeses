import http from "node:http";
import type { AddressInfo } from "node:net";
import { CheesesError } from "@cheeses/shared";
import type { AiModelSlot } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { callChatCompletion } from "../../../src/domains/ai/llm-client.js";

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
});
