import {
  API_PATHS,
  type CheckAnswerableRequest,
  type CheckAnswerableResponse,
  type McpConnectionInfoResponse,
  type McpTokenCreateRequest,
  type McpTokenCreatedResponse,
  type McpTokenListResponse,
  type McpTokenRevokeResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * MCP 域 API 方法分组（api-client.ts 拆分；v1.0 M10 本机 MCP 安全接入，契约 07 §2.2 / §4.2）：
 * 由 api-client.ts 以展开形式并入 apiClient 字面量，调用方仍统一走 `apiClient.<方法名>`。
 * `connection-info` 响应内嵌真实 Bearer 令牌（复制即可用），仅驻留运行时内存，严禁落任何
 * 入库真身文件与日志。v2.0 M18（ADR-094 / 契约 07 §4.2）：多命名令牌列表 / 签发 / 单独吊销
 * 三接口仅 Owner；明文令牌只在创建响应出现一次（服务端只存哈希），列表只含脱敏元数据。
 */
export const mcpApiClient = {
  /** GET /api/mcp/connection-info：脱敏令牌 + 复制即可用的 stdio/HTTP 配置 + 开放计数 + 7 工具。 */
  getConnectionInfo(): Promise<McpConnectionInfoResponse> {
    return requestJson<McpConnectionInfoResponse>(API_PATHS.MCP_CONNECTION_INFO);
  },

  /** GET /api/mcp/tokens：多命名令牌脱敏元数据列表（含已吊销项；绝无明文）。 */
  listTokens(): Promise<McpTokenListResponse> {
    return requestJson<McpTokenListResponse>(API_PATHS.MCP_TOKENS);
  },

  /** POST /api/mcp/tokens：签发命名令牌，响应含一次性明文与该令牌定制的双传输配置。 */
  createToken(payload: McpTokenCreateRequest): Promise<McpTokenCreatedResponse> {
    return requestJson<McpTokenCreatedResponse>(API_PATHS.MCP_TOKENS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** DELETE /api/mcp/tokens/:id：单独吊销（不影响其他令牌），列表刷新后状态转 revoked。 */
  revokeToken(tokenId: string): Promise<McpTokenRevokeResponse> {
    return requestJson<McpTokenRevokeResponse>(apiPathHelpers.mcpTokenById(tokenId), {
      method: "DELETE",
    });
  },

  /** POST /api/mcp/check-answerable：设置页单行命中测试框直调，与 MCP 工具共用同一三态结论。 */
  checkAnswerable(
    payload: CheckAnswerableRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<CheckAnswerableResponse> {
    return requestJson<CheckAnswerableResponse>(API_PATHS.MCP_CHECK_ANSWERABLE, {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  },
};
