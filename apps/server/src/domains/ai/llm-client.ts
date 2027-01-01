import { type AiModelSlot, CheesesError } from "@cheeses/shared";
import { logger } from "../../core/logger.js";
import { aiProviderDisplay, assertAiEndpointEgressAllowed } from "./model-config.js";

/**
 * 极薄 OpenAI-Compatible 客户端（ADR-051 / ADR-058，契约 06 §2.5）：Node 22 原生 `fetch`
 * 直打 `<base_url>/chat/completions`，单次请求-响应，零 SDK、零回落：
 * - 强制 `redirect: "error"` 防 SSRF（重定向一律拒绝，绝不跟随）；
 * - 超时经 `AbortSignal.timeout`（毫秒数由 `CHEESES_AI_TIMEOUT_MS` 现读，默认 60000）；
 * - 自动去重末尾 `/chat/completions`，兼容 HTTP 200 包裹错误对象、content 分片数组与
 *   推理模型 `reasoning_content` / `reasoning` 回包；
 * - 错误映射：HTTP 非 2xx → 502 `AI_ENDPOINT_ERROR`；连接失败 → 503
 *   `AI_ENDPOINT_UNREACHABLE`；重定向被拒 → 502；超时 → 504 `AI_ENDPOINT_TIMEOUT`。
 */

interface LlmChatMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

interface LlmCallOptions {
  /** 请求时现读的槽位脱敏视图（含 base_url / model / api_key_var）。 */
  readonly slot: AiModelSlot;
  /** 实际密钥本体（仅存在于本次调用的内存中，绝不入日志/审计/落盘）。 */
  readonly apiKey: string;
  readonly messages: readonly LlmChatMessage[];
  /** 超时毫秒；省略时现读 `CHEESES_AI_TIMEOUT_MS`（默认 60000）。 */
  readonly timeoutMs?: number;
  /** M9：结构化输出开关（`{"type":"json_object"}`，ADR-052）；省略不携带该字段。 */
  readonly responseFormat?: { readonly type: "json_object" };
  /**
   * v3.7 W3（可选私密开关，默认关闭不改其他调用方）：开启后错误消息只含固定安全
   * 文案与状态码（**不含端点返回体文本**），debug 日志不记录响应全文——证据整理
   * 管线调用时开启（端点错误体可能含用户原句，模型输出隔离失效防线）。
   */
  readonly quietErrors?: boolean;
}

interface LlmCallResult {
  readonly content: string;
  readonly provider: string;
  readonly request_model: string;
  readonly response_model: string;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly finish_reason: string;
  readonly latency_ms: number;
}

interface ChatCompletionPayload {
  model?: unknown;
  error?: unknown;
  msg?: unknown;
  message?: unknown;
  choices?: Array<{
    text?: unknown;
    message?: {
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
    };
    finish_reason?: unknown;
  }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

function buildCompletionsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function extractEmbeddedError(payload: ChatCompletionPayload): string | null {
  if (payload.error !== undefined && payload.error !== null) {
    if (typeof payload.error === "string" && payload.error.trim().length > 0) {
      return payload.error.trim().slice(0, 200);
    }
    if (typeof payload.error === "object") {
      const msg =
        (payload.error as { message?: unknown; msg?: unknown }).message ??
        (payload.error as { msg?: unknown }).msg;
      if (typeof msg === "string" && msg.trim().length > 0) {
        return msg.trim().slice(0, 200);
      }
    }
    return "端点返回了 error 对象";
  }
  if (!Array.isArray(payload.choices)) {
    const rawMsg =
      typeof payload.msg === "string"
        ? payload.msg
        : typeof payload.message === "string"
          ? payload.message
          : "";
    if (rawMsg.trim().length > 0) {
      return rawMsg.trim().slice(0, 200);
    }
  }
  return null;
}

function extractTextFromParts(parts: unknown[]): string | null {
  const segments: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      segments.push(part);
    } else if (part && typeof part === "object") {
      const rec = part as { text?: unknown; content?: unknown };
      if (typeof rec.text === "string") {
        segments.push(rec.text);
      } else if (typeof rec.content === "string") {
        segments.push(rec.content);
      }
    }
  }
  return segments.length > 0 ? segments.join("") : null;
}

/** 兼容标准字符串、多模态分片数组、推理模型 reasoning_content 与旧式 choices[0].text。 */
function extractChoiceContent(payload: ChatCompletionPayload): string | null {
  const first = payload.choices?.[0];
  if (!first) return null;
  const msg = first.message;
  if (msg) {
    if (typeof msg.content === "string") {
      if (msg.content.length > 0) return msg.content;
      // content 为空串时（部分推理模型仅输出思考段）尝试降级读取 reasoning_content / reasoning
      if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
        return msg.reasoning_content;
      }
      if (typeof msg.reasoning === "string" && msg.reasoning.length > 0) {
        return msg.reasoning;
      }
      return msg.content;
    }
    if (Array.isArray(msg.content)) {
      const joined = extractTextFromParts(msg.content);
      if (joined !== null) return joined;
    }
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
      return msg.reasoning_content;
    }
    if (typeof msg.reasoning === "string" && msg.reasoning.length > 0) {
      return msg.reasoning;
    }
  }
  if (typeof first.text === "string") {
    return first.text;
  }
  return null;
}

/**
 * 组装 Chat Completions 请求体。结构化抽取任务（`response_format: json_object`）在
 * 智谱 `bigmodel.cn` 端点显式关闭深度思考（`thinking: {"type":"disabled"}`）：
 * GLM 推理模型（如 GLM-5.3-Flash）对密集长文的思考链实测可达 135s+ 且会被其网关
 * 切断非流式请求（2026-12-05 M10 验收期实证：同负载关闭后 135s→10s 且 JSON 合法）。
 * 该字段仅对智谱域名注入（其全系模型宽容接受，glm-4-flash / glm-4.5-flash 实测 200），
 * 其他 OpenAI 兼容端点零影响；综述等非结构化任务保持默认思考行为不变。
 */
export function buildChatCompletionBody(options: {
  readonly model: string;
  readonly messages: readonly LlmChatMessage[];
  readonly responseFormat?: { readonly type: "json_object" };
  readonly baseUrl: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages,
    ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
  };
  if (options.responseFormat) {
    try {
      if (/(^|\.)bigmodel\.cn$/i.test(new URL(options.baseUrl).hostname)) {
        body.thinking = { type: "disabled" };
      }
    } catch {
      // base_url 非 URL（理论不可达：配置层已强校验 http(s) URL）时保持默认请求体
    }
  }
  return body;
}

function configKeyHints(slot: AiModelSlot): string[] {
  return [`base_url=${slot.base_url.length > 0 ? "(已配)" : "(空)"}`, `model=${slot.model}`];
}

function throwEndpointError(
  status: 502 | 503 | 504,
  code: "AI_ENDPOINT_ERROR" | "AI_ENDPOINT_UNREACHABLE" | "AI_ENDPOINT_TIMEOUT",
  message: string,
  slot: AiModelSlot,
  detailMessage: string,
): never {
  throw new CheesesError(status, code, message, {
    details: [
      {
        field: slot.api_key_var.length > 0 ? slot.api_key_var : "base_url",
        message: detailMessage,
      },
    ],
    remediation: `请检查「设置 → 模型」中的接口地址、模型名称与 API Key 配置（${configKeyHints(slot).join("、")}）后重试。`,
  });
}

export async function callChatCompletion(options: LlmCallOptions): Promise<LlmCallResult> {
  const { slot, apiKey, messages } = options;
  const timeoutMs = options.timeoutMs ?? 60000;
  const provider = aiProviderDisplay(slot.base_url);
  const startedAt = Date.now();

  const endpoint = buildCompletionsEndpoint(slot.base_url);
  await assertAiEndpointEgressAllowed(endpoint);

  let httpStatus = 0;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error", // 防 SSRF：端点重定向一律拒绝，绝不跟随
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        ...(apiKey.length > 0 ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(
        buildChatCompletionBody({
          model: slot.model,
          messages,
          responseFormat: options.responseFormat,
          baseUrl: slot.base_url,
        }),
      ),
    });
    httpStatus = response.status;

    const rawText = await response.text();
    // 私密开关（证据管线）：开启时不记录响应全文（端点错误体可能含用户原句）。
    if (!options.quietErrors) {
      logger.debug({ provider, task: slot.task, status: httpStatus, body: rawText }, "LLM 响应");
    }

    if (httpStatus < 200 || httpStatus >= 300) {
      let errDetail = `HTTP ${httpStatus}`;
      try {
        const errPayload = JSON.parse(rawText) as ChatCompletionPayload;
        const embedded = extractEmbeddedError(errPayload);
        if (embedded) errDetail = `HTTP ${httpStatus}：${embedded}`;
      } catch {
        // 非 JSON 错误体保持状态码摘要
      }
      // 私密开关：对外消息只保留状态码与固定文案（errDetail 可能含端点回显文本）。
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        options.quietErrors
          ? `模型服务返回异常（HTTP ${httpStatus}），已中止本次调用。`
          : `模型服务返回异常（${errDetail}），已中止本次调用。`,
        slot,
        errDetail,
      );
    }

    let payload: ChatCompletionPayload;
    try {
      payload = JSON.parse(rawText) as ChatCompletionPayload;
    } catch {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型服务响应不是合法 JSON（请确认接口地址指向 OpenAI 兼容端点，例如以 /v1 结尾）。",
        slot,
        "响应体 JSON 解析失败",
      );
    }

    const embeddedError = extractEmbeddedError(payload);
    if (embeddedError) {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        `模型服务返回错误：${embeddedError}`,
        slot,
        embeddedError,
      );
    }

    const content = extractChoiceContent(payload);
    if (content === null) {
      const topKeys =
        payload && typeof payload === "object" ? Object.keys(payload).slice(0, 8).join(", ") : "";
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        `模型服务响应缺少有效的回复内容（返回字段：${topKeys || "空"}），请确认接口地址与模型名称支持 OpenAI Chat Completions 协议。`,
        slot,
        `响应缺少回复内容字段（keys: ${topKeys}）`,
      );
    }

    const inputTokens =
      typeof payload.usage?.prompt_tokens === "number" ? payload.usage.prompt_tokens : null;
    const outputTokens =
      typeof payload.usage?.completion_tokens === "number" ? payload.usage.completion_tokens : null;
    const finishReason =
      typeof payload.choices?.[0]?.finish_reason === "string"
        ? payload.choices[0].finish_reason
        : "";

    return {
      content,
      provider,
      request_model: slot.model,
      response_model: typeof payload.model === "string" ? payload.model : slot.model,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      finish_reason: finishReason,
      latency_ms: Date.now() - startedAt,
    };
  } catch (err) {
    if (err instanceof CheesesError) {
      throw err;
    }
    const latencyMs = Date.now() - startedAt;
    logger.warn(
      { provider, task: slot.task, status: httpStatus, latency_ms: latencyMs, err },
      "LLM 调用失败",
    );

    const name = err instanceof Error ? err.name : "";
    const causeMessage =
      err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throwEndpointError(
        504,
        "AI_ENDPOINT_TIMEOUT",
        "模型服务响应超时，请稍后重试或适当调大超时配置。",
        slot,
        `超过 ${timeoutMs}ms 未返回`,
      );
    }
    if (causeMessage.toLowerCase().includes("redirect")) {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型端点返回重定向，已按 SSRF 防线拒绝跟随（请填写最终直连地址）。",
        slot,
        "重定向被拒绝（redirect: error）",
      );
    }
    throwEndpointError(
      503,
      "AI_ENDPOINT_UNREACHABLE",
      "暂时无法连接模型服务，请确认接口地址与网络可用后重试。",
      slot,
      err instanceof Error ? err.message : String(err),
    );
  }
}
