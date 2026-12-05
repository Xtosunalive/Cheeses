import {
  API_PATHS,
  type CheckAnswerableRequest,
  type CheckAnswerableResponse,
  type McpConnectionInfoResponse,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * MCP 域 API 方法分组（api-client.ts 拆分；v1.0 M10 本机 MCP 安全接入，契约 07 §2.2）：
 * 由 api-client.ts 以展开形式并入 apiClient 字面量，调用方仍统一走 `apiClient.<方法名>`。
 * 三条路径均为仅 LocalOwner 回环可调的管理/测试接口；`connection-info` 与 `rotate` 响应
 * 内嵌真实 Bearer 令牌（复制即可用），仅驻留运行时内存，严禁落任何入库真身文件与日志。
 */
export const mcpApiClient = {
  /** GET /api/mcp/connection-info：脱敏令牌 + 复制即可用的 stdio/HTTP 配置 + 开放计数 + 7 工具。 */
  getConnectionInfo(): Promise<McpConnectionInfoResponse> {
    return requestJson<McpConnectionInfoResponse>(API_PATHS.MCP_CONNECTION_INFO);
  },

  /** POST /api/mcp/token/rotate：重置本机随机 Bearer 令牌，响应即 connection-info 完整形态。 */
  rotateToken(): Promise<McpConnectionInfoResponse> {
    return requestJson<McpConnectionInfoResponse>(API_PATHS.MCP_TOKEN_ROTATE, {
      method: "POST",
    });
  },

  /** POST /api/mcp/check-answerable：设置页单行命中测试框直调，与 MCP 工具共用同一三态结论。 */
  checkAnswerable(payload: CheckAnswerableRequest): Promise<CheckAnswerableResponse> {
    return requestJson<CheckAnswerableResponse>(API_PATHS.MCP_CHECK_ANSWERABLE, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};
