import { expect } from "@playwright/test";
import { API_PATHS, type McpToolName } from "../../packages/shared/src/index.js";
import { assertNoPathLeakage } from "./fixtures.js";

interface JsonRpcMessage {
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface McpExchange {
  readonly status: number;
  readonly sessionId: string | null;
  readonly rawText: string;
  readonly messages: readonly JsonRpcMessage[];
}

function parseSseMessages(raw: string): JsonRpcMessage[] {
  return raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((data) => data.length > 0 && data !== "[DONE]")
    .map((data) => JSON.parse(data) as JsonRpcMessage);
}

async function postMcpHttp(
  baseUrl: string,
  bearer: string,
  sessionId: string | null,
  payload: unknown,
): Promise<McpExchange> {
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  const rawText = await res.text();
  expect(res.status, `POST ${API_PATHS.MCP_HTTP_ENDPOINT} must succeed: ${rawText}`).toBe(200);
  const contentType = res.headers.get("content-type") ?? "";
  const messages = contentType.includes("text/event-stream")
    ? parseSseMessages(rawText)
    : rawText.trim().length > 0
      ? [JSON.parse(rawText) as JsonRpcMessage]
      : [];
  return {
    status: res.status,
    sessionId: res.headers.get("mcp-session-id"),
    rawText,
    messages,
  };
}

function unwrapToolResult(result: unknown, context: string): unknown {
  expect(result, `${context} result must be an object`).toEqual(expect.any(Object));
  expect((result as { isError?: unknown }).isError, `${context} must not fail`).not.toBe(true);
  const record = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  const text = record.content?.find((item) => item.type === "text")?.text;
  expect(text, `${context} must return a text content block`).toBeTruthy();
  return JSON.parse(text as string);
}

export class McpHttpClient {
  private nextId = 1;
  private sessionId: string | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly bearer: string,
    private readonly vault: { readonly dir: string; readonly realDir: string },
  ) {}

  async initialize(): Promise<void> {
    const exchange = await postMcpHttp(this.baseUrl, this.bearer, this.sessionId, {
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "cheeses-v314-w3-e2e", version: "1.0.0" },
      },
    });
    assertNoPathLeakage(exchange.rawText, this.vault, "MCP initialize");
    const message = exchange.messages.find((item) => typeof item.id === "number");
    expect(message, "MCP initialize must return a response").toBeTruthy();
    expect(message?.error, "MCP initialize must not return an error").toBeUndefined();
    if (exchange.sessionId) {
      this.sessionId = exchange.sessionId;
      const notified = await postMcpHttp(this.baseUrl, this.bearer, this.sessionId, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      assertNoPathLeakage(notified.rawText, this.vault, "MCP initialized notification");
    }
  }

  async callTool(name: McpToolName, args: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    const exchange = await postMcpHttp(this.baseUrl, this.bearer, this.sessionId, {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assertNoPathLeakage(exchange.rawText, this.vault, `MCP ${name}`);
    const message = exchange.messages.find((item) => item.id === id);
    expect(message, `MCP ${name} must return a response`).toBeTruthy();
    expect(message?.error, `MCP ${name} must not return an error`).toBeUndefined();
    return unwrapToolResult(message?.result, name);
  }
}
