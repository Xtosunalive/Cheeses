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

const SUMMARY_QUEUE_REJECT_REASON_LABELS: Record<string, string> = {
  no_candidates: "当前没有需要更新或重试的摘要",
  already_running: "已有摘要更新任务正在运行",
  interrupted_requires_manual_resume: "上次更新已中断，请手动点击「继续更新」",
  consent_disabled_or_model_unconfigured: "摘要自动更新未开启或模型未配置",
  runtime_disposed: "当前知识库已切换或正在关闭，请稍后重试",
  job_create_failed: "创建摘要更新任务失败，请稍后重试",
};

const DEFAULT_SUMMARY_QUEUE_REJECT_REASON = "当前暂无可执行的摘要更新任务";

/** 将增量摘要队列拒收原因码映射为平实中文人话（绝不向用户输出原始英文蛇形码）。 */
export function formatSummaryQueueRejectReason(reason?: string | null): string {
  const normalized = reason?.trim();
  if (!normalized) return DEFAULT_SUMMARY_QUEUE_REJECT_REASON;
  return SUMMARY_QUEUE_REJECT_REASON_LABELS[normalized] ?? DEFAULT_SUMMARY_QUEUE_REJECT_REASON;
}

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

  /** GET /api/documents/:id/summary-at-line?line=N — 按文档 ID 与行号只读读取原段 L0 摘要。 */
  getDocumentSummaryAtLine(
    documentId: string,
    line: number,
    signal?: AbortSignal,
  ): Promise<ContextLayerSummary> {
    const url = withQuery(apiPathHelpers.documentSummaryAtLine(documentId), {
      line: String(line),
    });
    return requestJson<ContextLayerSummary>(url, {
      cache: "no-store",
      signal,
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
