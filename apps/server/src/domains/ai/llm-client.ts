import { type AiModelSlot, CheesesError } from "@cheeses/shared";
import { logger } from "../../core/logger.js";
import { aiProviderDisplay } from "./model-config.js";

/**
 * 极薄 OpenAI-Compatible 客户端（ADR-051，契约 06 §2.5）：Node 22 原生 `fetch`
 * 直打 `<base_url>/chat/completions`，单次请求-响应，零 SDK、零回落：
 * - 强制 `redirect: "error"` 防 SSRF（重定向一律拒绝，绝不跟随）；
 * - 超时经 `AbortSignal.timeout`（毫秒数由 `CHEESES_AI_TIMEOUT_MS` 现读，默认 60000）；
 * - 错误映射：HTTP 非 2xx → 502 `AI_ENDPOINT_ERROR`；连接失败 → 503
 *   `AI_ENDPOINT_UNREACHABLE`；重定向被拒 → 502（端点配置不当）；超时 → 504
 *   `AI_ENDPOINT_TIMEOUT`。响应与错误全文仅经 `core/logger` 出口（pino redact 已内建）。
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
  choices?: Array<{
    message?: { content?: unknown };
    finish_reason?: unknown;
  }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

/** 端点配置排查键位（错误 details 与 models/test 文案共用；仅键名绝无密钥）。 */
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
    remediation: `请检查 .env 中 ${configKeyHints(slot).join("、")} 等模型配置后重试。`,
  });
}

export async function callChatCompletion(options: LlmCallOptions): Promise<LlmCallResult> {
  const { slot, apiKey, messages } = options;
  const timeoutMs = options.timeoutMs ?? 60000;
  const provider = aiProviderDisplay(slot.base_url);
  const startedAt = Date.now();

  let httpStatus = 0;
  try {
    const response = await fetch(`${slot.base_url.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      redirect: "error", // 防 SSRF：端点重定向一律拒绝，绝不跟随
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        ...(apiKey.length > 0 ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: slot.model,
        messages,
        ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
      }),
    });
    httpStatus = response.status;

    const rawText = await response.text();
    // 响应全文经日志出口（redact 兜底脱敏；本机排障可见端点回包形态）
    logger.debug({ provider, task: slot.task, status: httpStatus, body: rawText }, "LLM 响应");

    if (httpStatus < 200 || httpStatus >= 300) {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型服务返回了无法使用的响应，已按「绝不静默回落」原则中止本次调用。",
        slot,
        `HTTP ${httpStatus}`,
      );
    }

    let payload: ChatCompletionPayload;
    try {
      payload = JSON.parse(rawText) as ChatCompletionPayload;
    } catch {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型服务响应不是合法 JSON，已中止本次调用。",
        slot,
        "响应体 JSON 解析失败",
      );
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型服务响应缺少有效的 choices[0].message.content，已中止本次调用。",
        slot,
        "响应缺少 chat.completion 内容字段",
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
    // 错误全文经日志出口（redact 兜底脱敏）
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
        "模型服务响应超时，请稍后重试或调大 CHEESES_AI_TIMEOUT_MS。",
        slot,
        `超过 ${timeoutMs}ms 未返回`,
      );
    }
    if (causeMessage.toLowerCase().includes("redirect")) {
      throwEndpointError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型端点返回重定向，已按 SSRF 防线拒绝跟随（绝不跟随跳转）。",
        slot,
        "重定向被拒绝（redirect: error）",
      );
    }
    throwEndpointError(
      503,
      "AI_ENDPOINT_UNREACHABLE",
      "暂时无法连接模型服务，请确认端点已启动或网络可用后重试。",
      slot,
      err instanceof Error ? err.message : String(err),
    );
  }
}
