import {
  API_PATHS,
  type ContextLayerDetailLevel,
  type ContextLayerSummary,
  type EnableSummaryConsentRequest,
  type McpPreviewQueryRequest,
  type McpPreviewQueryResponse,
  type SummaryConsentView,
  type SummaryQueueStatus,
  type TriggerSummaryQueueRequest,
  type TriggerSummaryQueueResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

/**
 * v3.8 W3–W5 客户端方法（ADR-122 / ADR-128）：
 * - 原段 L0/L1/L2 分层只读摘要；
 * - 增量摘要后台生成持续许可（查询 / 开启 / 撤销）与队列状态/触发；
 * - MCP 原段直达暴露试查（POST /api/mcp/preview-query）。
 */
export const v38ApiClient = {
  /** GET /api/passages/:id/summary — 按 detail_level 读取原段分层摘要。 */
  getPassageSummary(
    passageId: string,
    detailLevel?: ContextLayerDetailLevel,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ContextLayerSummary> {
    const url = withQuery(apiPathHelpers.passageSummary(passageId), {
      detail_level: detailLevel,
    });
    return requestJson<ContextLayerSummary>(url, {
      cache: "no-store",
      signal: options?.signal,
    });
  },

  /** GET /api/settings/summary-consent — 查询增量摘要持续许可脱敏状态。 */
  getSummaryConsent(): Promise<SummaryConsentView> {
    return requestJson<SummaryConsentView>(API_PATHS.SETTINGS_SUMMARY_CONSENT);
  },

  /** POST /api/settings/summary-consent/enable — 本人显式开启增量摘要持续许可。 */
  enableSummaryConsent(payload?: EnableSummaryConsentRequest): Promise<SummaryConsentView> {
    return requestJson<SummaryConsentView>(API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  },

  /** POST /api/settings/summary-consent/disable — 本人显式撤销增量摘要持续许可。 */
  disableSummaryConsent(): Promise<SummaryConsentView> {
    return requestJson<SummaryConsentView>(API_PATHS.SETTINGS_SUMMARY_CONSENT_DISABLE, {
      method: "POST",
    });
  },

  /** GET /api/summary/queue/status — 查询增量摘要后台队列状态。 */
  getSummaryQueueStatus(): Promise<SummaryQueueStatus> {
    return requestJson<SummaryQueueStatus>(API_PATHS.SUMMARY_QUEUE_STATUS);
  },

  /** POST /api/summary/queue/run — 触发增量摘要后台队列执行。 */
  runSummaryQueue(payload?: TriggerSummaryQueueRequest): Promise<TriggerSummaryQueueResponse> {
    return requestJson<TriggerSummaryQueueResponse>(API_PATHS.SUMMARY_QUEUE_RUN, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  },

  /** POST /api/summary/queue/retry — 重试失败/中断的增量摘要队列任务。 */
  retrySummaryQueue(payload?: TriggerSummaryQueueRequest): Promise<TriggerSummaryQueueResponse> {
    return requestJson<TriggerSummaryQueueResponse>(API_PATHS.SUMMARY_QUEUE_RETRY, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  },

  /** POST /api/mcp/preview-query — MCP 原段直达暴露试查。 */
  previewMcpQuery(
    payload: McpPreviewQueryRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<McpPreviewQueryResponse> {
    return requestJson<McpPreviewQueryResponse>(API_PATHS.MCP_PREVIEW_QUERY, {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  },
};
