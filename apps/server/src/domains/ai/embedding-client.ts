import {
  type AiModelSlot,
  CheesesError,
  type ErrorCode,
  type PassageSearchDegradedReason,
} from "@cheeses/shared";
import { logger } from "../../core/logger.js";
import {
  aiProviderDisplay,
  assertAiEndpointEgressAllowed,
  resolveAiTimeoutMs,
} from "./model-config.js";

/**
 * 极薄 OpenAI-Compatible `/embeddings` 客户端（v3.8 W2，ADR-124 / ADR-127）：
 * - Node 22 原生 `fetch` 直打 `<base_url>/embeddings`，零 SDK、零静默回落；
 * - 强制 `redirect: "error"` 防 SSRF；
 * - 超时经 `AbortSignal.timeout`（默认 `CHEESES_AI_TIMEOUT_MS` / 60000ms）；
 * - 显式映射降级原因码，供检索层零静默失败透出。
 */

export interface EmbeddingCallOptions {
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly inputs: readonly string[];
  readonly timeoutMs?: number;
  readonly quietErrors?: boolean;
}

export interface EmbeddingCallResult {
  readonly vectors: readonly Float32Array[];
  readonly model: string;
  readonly input_tokens: number | null;
  readonly latency_ms: number;
}

export class EmbeddingClientError extends CheesesError {
  readonly degradedReason: PassageSearchDegradedReason;
  readonly upstreamStatus?: number;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    degradedReason: PassageSearchDegradedReason,
    options?: { remediation?: string; upstreamStatus?: number },
  ) {
    super(status, code, message, options);
    this.name = "EmbeddingClientError";
    this.degradedReason = degradedReason;
    this.upstreamStatus = options?.upstreamStatus;
  }
}

function buildEmbeddingsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/embeddings$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/embeddings`;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    error.message.toLowerCase().includes("timed out")
  );
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  const causeMsg =
    error.cause instanceof Error ? error.cause.message.toLowerCase() : String(error.cause ?? "");
  return msg.includes("redirect") || causeMsg.includes("redirect");
}

function parseEmbeddingVectors(payload: unknown, expectedCount: number): Float32Array[] {
  if (!payload || typeof payload !== "object") {
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      "Embedding 端点返回非法 JSON 对象。",
      "embedding_endpoint_error",
    );
  }
  const rec = payload as { data?: unknown; error?: unknown };
  if (rec.error !== undefined && rec.error !== null) {
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      "Embedding 端点返回 error 对象。",
      "embedding_endpoint_error",
    );
  }
  if (!Array.isArray(rec.data)) {
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      "Embedding 端点缺少 data 数组。",
      "embedding_endpoint_error",
    );
  }

  const indexed: Array<{ index: number; vec: Float32Array }> = [];
  for (let i = 0; i < rec.data.length; i++) {
    const item = rec.data[i] as { index?: unknown; embedding?: unknown } | undefined;
    if (!item || !Array.isArray(item.embedding) || item.embedding.length === 0) {
      throw new EmbeddingClientError(
        502,
        "AI_ENDPOINT_ERROR",
        "Embedding 端点返回空向量。",
        "embedding_endpoint_error",
      );
    }
    const vec = new Float32Array(item.embedding.length);
    for (let j = 0; j < item.embedding.length; j++) {
      const val = Number(item.embedding[j]);
      if (!Number.isFinite(val)) {
        throw new EmbeddingClientError(
          502,
          "AI_ENDPOINT_ERROR",
          "Embedding 向量包含非有限数值。",
          "embedding_endpoint_error",
        );
      }
      vec[j] = val;
    }
    const index = typeof item.index === "number" ? item.index : i;
    indexed.push({ index, vec });
  }
  indexed.sort((a, b) => a.index - b.index);
  if (indexed.length !== expectedCount) {
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      `Embedding 返回数量不匹配（预期 ${expectedCount}，实际 ${indexed.length}）。`,
      "embedding_endpoint_error",
    );
  }
  return indexed.map((entry) => entry.vec);
}

export async function callEmbeddings(options: EmbeddingCallOptions): Promise<EmbeddingCallResult> {
  const { slot, apiKey, inputs, quietErrors = false } = options;
  if (!slot.enabled) {
    throw new EmbeddingClientError(
      503,
      "CONFIG_ERROR",
      "语义检索模型（Embedding）尚未配置。",
      "embedding_not_configured",
      { remediation: "请在「设置 → 模型」中配置语义检索模型（Embedding）槽位。" },
    );
  }
  if (inputs.length === 0) {
    return { vectors: [], model: slot.model, input_tokens: 0, latency_ms: 0 };
  }

  const endpoint = buildEmbeddingsEndpoint(slot.base_url);
  await assertAiEndpointEgressAllowed(endpoint);
  const timeoutMs = options.timeoutMs ?? resolveAiTimeoutMs();
  const provider = aiProviderDisplay(slot.base_url);
  const startedAt = Date.now();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: slot.model,
        input: inputs,
      }),
    });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (isAbortOrTimeoutError(error)) {
      throw new EmbeddingClientError(
        504,
        "AI_ENDPOINT_TIMEOUT",
        `Embedding 端点超时（>${timeoutMs}ms）。`,
        "embedding_endpoint_timeout",
      );
    }
    if (isRedirectError(error)) {
      throw new EmbeddingClientError(
        502,
        "AI_ENDPOINT_ERROR",
        "Embedding 端点返回重定向，已按安全策略拒绝跟随。",
        "embedding_endpoint_error",
      );
    }
    logger.debug(
      { provider, model: slot.model, latency_ms: latencyMs },
      "Embedding endpoint unreachable",
    );
    throw new EmbeddingClientError(
      503,
      "AI_ENDPOINT_UNREACHABLE",
      `无法连接 Embedding 端点（${provider}）。`,
      "embedding_endpoint_unreachable",
    );
  }

  const latencyMs = Date.now() - startedAt;
  const rawText = await res.text();
  if (!res.ok) {
    const detail = quietErrors
      ? `HTTP ${res.status}`
      : `HTTP ${res.status}: ${rawText.slice(0, 120)}`;
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      `Embedding 端点返回错误（${detail}）。`,
      "embedding_endpoint_error",
      { upstreamStatus: res.status },
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw new EmbeddingClientError(
      502,
      "AI_ENDPOINT_ERROR",
      "Embedding 端点返回非 JSON 响应。",
      "embedding_endpoint_error",
    );
  }

  const vectors = parseEmbeddingVectors(payload, inputs.length);
  const usage = (payload as { usage?: { prompt_tokens?: unknown } }).usage;
  const inputTokens = typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : null;

  return {
    vectors,
    model: slot.model,
    input_tokens: inputTokens,
    latency_ms: latencyMs,
  };
}
