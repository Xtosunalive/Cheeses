import {
  API_PATHS,
  type ContextLayerDetailLevel,
  type ContextLayerSummary,
  type McpPreviewMemoryRequest,
  type McpPreviewQueryRequest,
  type McpPreviewQueryResponse,
  type McpSearchMemoryOutput,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

const SUMMARY_ERROR_LABELS: Record<string, string> = {
  pii_blocked: "该原段命中隐私保护规则，已按策略跳过摘要生成",
  pii_guard_failed: "隐私脱敏检查异常，已暂停该原段摘要生成",
  source_mismatch: "原文已发生变动，请先重新扫描后再重试",
  summary_generation_failed: "摘要生成失败，请检查「设置 → 模型与索引」中的对话模型配置后重试",
  summary_cache_failed: "无法保存摘要缓存，请检查本地存储后重试",
  summary_audit_failed: "无法保存摘要运行记录，请检查本地存储后重试",
  summary_job_error: "摘要生成执行异常，请重试",
  user_paused: "已暂停，已生成的摘要已保留，可随时重新生成",
  runtime_disposed: "知识库已切换或重启，生成已中断，请重试",
  consent_revoked_or_changed: "模型或隐私策略已变更，请重试",
  model_changed: "对话模型配置已变更，请重新生成",
  not_configured: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
  model_not_configured: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
  chat_model_not_configured: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
  UNAUTHORIZED: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
  AI_ENDPOINT_ERROR:
    "对话模型接口返回错误，请检查「设置 → 模型与索引」中的接口地址、模型名与配额后重试",
  AI_ENDPOINT_UNREACHABLE: "无法连接到对话模型服务，请检查模型地址与网络状态后重试",
  AI_ENDPOINT_TIMEOUT: "对话模型响应超时，请稍后重试",
  AI_OUTPUT_TRUNCATED: "对话模型输出被截断，请重试或更换模型",
  PATH_FORBIDDEN: "当前路径不允许生成摘要",
  ROLE_FORBIDDEN: "当前账号无权生成摘要",
  AI_SCOPE_FORBIDDEN: "当前文档未开放对话模型处理，已按访问策略拦截",
  AI_CONSENT_REQUIRED: "当前文档尚未授权对话模型处理",
  NETWORK_ERROR: "无法连接本地服务，请确认服务正在运行后重试",
  invalid_summary_output: "对话模型返回格式不符合要求，请更换兼容 JSON 输出的模型后重试",
  invalid_json: "对话模型返回格式不符合要求，请更换兼容 JSON 输出的模型后重试",
  non_object_payload: "对话模型返回格式不符合要求，请更换兼容 JSON 输出的模型后重试",
  missing_l0: "对话模型返回内容缺少摘要字段，请重试",
  empty_l0: "对话模型返回了空摘要，请重试",
  invalid_l1_facts: "对话模型返回要点格式有误，请重试",
  invalid_range: "原文行号范围无效，无法生成摘要",
  line_out_of_range: "原文行号超出文档范围，请重新扫描后再试",
  empty_excerpt: "所选原段内容为空，无法生成摘要",
  hash_mismatch: "原文内容已变动，请先重新扫描后再试",
};

const PREFIX_ERROR_CODES = [
  "AI_ENDPOINT_ERROR",
  "AI_ENDPOINT_UNREACHABLE",
  "AI_ENDPOINT_TIMEOUT",
  "AI_OUTPUT_TRUNCATED",
  "AI_SCOPE_FORBIDDEN",
  "AI_CONSENT_REQUIRED",
  "invalid_summary_output",
  "pii_blocked",
  "pii_guard_failed",
  "source_mismatch",
  "summary_generation_failed",
  "chat_model_not_configured",
  "model_not_configured",
  "not_configured",
] as const;

const SNAKE_OR_CONST_CODE_RE = /\b(?:[a-z]+_[a-z0-9_]+|[A-Z]{2,}_[A-Z0-9_]+)\b/;

/** 将摘要缓存/按需生成中的后端英文错误码统一转换为可读中文（零英文蛇形码透出）。 */
export function formatSummaryErrorMessage(raw?: string | null): string {
  const normalized = raw?.trim();
  if (!normalized) return "摘要生成失败，请重试";
  const exact = SUMMARY_ERROR_LABELS[normalized];
  if (exact) return exact;
  for (const code of PREFIX_ERROR_CODES) {
    if (normalized.startsWith(code) || normalized.includes(code)) {
      const mapped = SUMMARY_ERROR_LABELS[code];
      if (mapped) return mapped;
    }
  }
  if (/^[A-Za-z0-9_:\s().,/-]+$/.test(normalized) || SNAKE_OR_CONST_CODE_RE.test(normalized)) {
    return "摘要生成失败，请检查「设置 → 模型与索引」中的对话模型配置后重试";
  }
  return normalized;
}

/**
 * v3.8–v3.10 上下文分层摘要与 MCP 试查客户端方法（ADR-122 / ADR-128）：
 * - 原段 L0/L1/L2 分层只读读取与按需生成；
 * - 按文档行号读取与按需生成 L0 摘要；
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

  /** POST /api/passages/:id/summary/generate — 按需生成（或强制重算）原段分层摘要。 */
  generatePassageSummary(
    passageId: string,
    payload?: { readonly detail_level?: ContextLayerDetailLevel; readonly force?: boolean },
    options?: { readonly signal?: AbortSignal },
  ): Promise<ContextLayerSummary> {
    return requestJson<ContextLayerSummary>(apiPathHelpers.passageSummaryGenerate(passageId), {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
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

  /** POST /api/documents/:id/summary-at-line/generate — 按文档 ID 与行号按需生成原段摘要。 */
  generateDocumentSummaryAtLine(
    documentId: string,
    payload: { readonly line: number; readonly force?: boolean },
    options?: { readonly signal?: AbortSignal },
  ): Promise<ContextLayerSummary> {
    return requestJson<ContextLayerSummary>(
      apiPathHelpers.documentSummaryAtLineGenerate(documentId),
      {
        method: "POST",
        body: JSON.stringify(payload),
        signal: options?.signal,
      },
    );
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

  /** POST /api/mcp/preview-memory — MCP 综合记忆预览（v3.16 AC-R10-21，仅 Owner）。 */
  previewMcpMemory(
    payload: McpPreviewMemoryRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<McpSearchMemoryOutput> {
    return requestJson<McpSearchMemoryOutput>(API_PATHS.MCP_PREVIEW_MEMORY, {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  },
};
