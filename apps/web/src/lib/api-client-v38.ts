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
  not_running: "当前没有运行中的摘要更新任务",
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

const SUMMARY_ERROR_LABELS: Record<string, string> = {
  pii_blocked: "该原段命中隐私保护规则，已按策略跳过摘要生成",
  pii_guard_failed: "隐私脱敏检查异常，已暂停该原段摘要生成",
  source_mismatch: "原文已发生变动，请先重新扫描后再重试",
  summary_generation_failed: "摘要生成失败，请检查模型配置后重试",
  summary_job_error: "摘要队列执行异常，请重试",
  user_paused: "已暂停，已生成的摘要已保留，可随时继续更新",
  runtime_disposed: "知识库已切换或重启，任务已中断，可手动继续",
  consent_revoked_or_changed: "摘要许可已变更或关闭，任务已停止",
  model_changed: "模型配置已变更，任务已停止，请按需重新启动",
};

/** 将摘要缓存/队列中的后端英文错误码统一转换为可读中文（零英文蛇形码透出）。 */
export function formatSummaryErrorMessage(raw?: string | null): string {
  const normalized = raw?.trim();
  if (!normalized) return "摘要生成失败，请重试";
  if (SUMMARY_ERROR_LABELS[normalized]) return SUMMARY_ERROR_LABELS[normalized];
  if (normalized.startsWith("AI_ENDPOINT_ERROR")) {
    return "摘要模型接口返回错误，请检查「设置 → 模型」中的接口地址、模型名与配额后重试";
  }
  if (normalized.startsWith("AI_ENDPOINT_UNREACHABLE")) {
    return "无法连接到摘要模型服务，请检查模型地址与网络状态后重试";
  }
  if (normalized.startsWith("AI_ENDPOINT_TIMEOUT")) {
    return "摘要模型响应超时，请稍后重试";
  }
  if (normalized.startsWith("invalid_summary_output")) {
    return "摘要模型返回格式不符合要求，请更换兼容 JSON 输出的模型后重试";
  }
  if (/^[A-Za-z0-9_:\s()-]+$/.test(normalized)) {
    return "摘要生成失败，请检查模型配置后重试";
  }
  return normalized;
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

  /** POST /api/summary/queue/pause — 暂停运行中的摘要队列并保留已生成缓存。 */
  pauseSummaryQueue(): Promise<TriggerSummaryQueueResponse> {
    return requestJson<TriggerSummaryQueueResponse>(API_PATHS.SUMMARY_QUEUE_PAUSE, {
      method: "POST",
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
