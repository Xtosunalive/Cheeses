import type { IncomingMessage, ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type McpToolContext, createMcpToolServer } from "./tool-registry.js";

/**
 * MCP 双传输层（契约 07 §2.3 / AC-R10-01）：stdio 与本机回环 Streamable HTTP 共用
 * `tool-registry.ts` 的同一只读工具层，本文件零业务语义：
 * - HTTP 采用 SDK 无状态模式（`sessionIdGenerator: undefined`）：每个 POST /mcp 请求
 *   新建一对 McpServer + transport 处理单请求并立即回收（无会话态、无粘性会话，
 *   重置令牌/换库立即生效，回环单用户场景无需会话亲和）；
 * - `enableJsonResponse: true`：单请求单 JSON 响应体（非 SSE 流），与无状态模式配套，
 *   curl/任意 MCP 客户端以普通 JSON 语义消费（Accept 需含 application/json）；
 * - stdio 为单会话长连接（`StdioServerTransport`，协议帧走 stdout，日志只进 stderr）。
 */

export type McpHttpRequestHandler = (
  incoming: IncomingMessage,
  outgoing: ServerResponse,
) => Promise<void>;

/** Streamable HTTP 无状态处理器工厂（每个 POST /mcp 请求独立构建并回收）。 */
export function createMcpHttpHandler(ctx: McpToolContext): McpHttpRequestHandler {
  return async function handleMcpHttpRequest(incoming, outgoing) {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const server = createMcpToolServer(ctx);
    await server.connect(transport);
    try {
      await transport.handleRequest(incoming, outgoing);
    } finally {
      // 无状态单请求：完成后立即回收（close 级联关闭 transport，防句柄泄漏）。
      await server.close();
    }
  };
}

/** stdio 长会话接入（阻塞至客户端断开；由 mcp-stdio.ts 入口持有生命周期）。 */
export async function connectMcpStdio(ctx: McpToolContext): Promise<void> {
  const server = createMcpToolServer(ctx);
  await server.connect(new StdioServerTransport());
}
