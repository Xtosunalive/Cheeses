import {
  API_PATHS,
  type ContextLayerDetailLevel,
  type ContextLayerSummary,
  type McpPreviewQueryRequest,
  type McpPreviewQueryResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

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
