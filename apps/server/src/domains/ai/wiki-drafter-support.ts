import { type AiModelSlot, CheesesError } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import { classifyLlmJsonOutput } from "./llm-output-classify.js";
import { resolveAiTimeoutMs } from "./model-config.js";
import {
  type FencedDocumentChunk,
  type LlmWikiDraftOutput,
  LlmWikiDraftOutputSchema,
  WIKI_SYSTEM_PROMPT,
  buildValidationRetryMessage,
  buildWikiUserMessage,
} from "./prompt-fence.js";

/**
 * LLM Wiki 起草支撑件（从 wiki-drafter.ts 拆出保持宿主 ≤400 行，AGENTS §3）：
 * - `WikiDraftAuditWriter`：llm_call / pii_event / 单次确认摘要落 ai_audit_logs
 *   （契约 06 §5.2，0 正文 0 密钥，写入后按保留天数触发过期清理）；
 * - `callWikiChunk`：单块综述调用 + ADR-093 四分类——截断（finish_reason=length）
 *   不回喂残文直接 502 `AI_OUTPUT_TRUNCATED`；正常未闭合确定性补齐后重过全量
 *   Schema 硬门；畸形/结构非法回喂重试 1 次（连续 2 次非法整单作废 502）。
 */

export type WikiLlmCaller = DiscoveryLlmCaller;

/** 综述起草审计写入器（category llm_call / pii_event，operation 恒 "wiki"）。 */
export class WikiDraftAuditWriter {
  private readonly store: ReadModelStore;
  private retentionResolver: (() => number) | null = null;

  constructor(store: ReadModelStore) {
    this.store = store;
  }

  setRetentionResolver(resolver: (() => number) | null): void {
    this.retentionResolver = resolver;
  }

  appendLlm(
    conceptId: string,
    slot: AiModelSlot,
    status: "ok" | "error",
    detailSummary: string,
    durationMs: number,
    result?: {
      readonly provider: string;
      readonly requestModel: string;
      readonly responseModel: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly finishReason: string;
    },
  ): void {
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "wiki",
        actor: "LocalOwner",
        provider: result?.provider ?? "",
        request_model: result?.requestModel ?? slot.model,
        response_model: result?.responseModel ?? "",
        input_tokens: result?.inputTokens ?? null,
        output_tokens: result?.outputTokens ?? null,
        finish_reason: result?.finishReason ?? "",
        status,
        ref_ids: [conceptId],
        detail_summary: detailSummary,
        duration_ms: durationMs,
      },
      this.retentionDays(),
    );
  }

  appendPii(status: "ok" | "skipped", conceptId: string, detailSummary: string): void {
    this.store.appendAiAuditLog(
      {
        category: "pii_event",
        operation: "wiki",
        actor: "LocalOwner",
        provider: "",
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status,
        ref_ids: [conceptId],
        detail_summary: detailSummary,
        duration_ms: 0,
      },
      this.retentionDays(),
    );
  }

  /** v1.3 单次确认摘要落账（AC-R13-06）：仅放行当次起草，绝不改写允许范围策略。 */
  appendConsent(conceptId: string, reasons: readonly string[]): void {
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "wiki",
        actor: "LocalOwner",
        provider: "",
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status: "ok",
        ref_ids: [conceptId],
        detail_summary: `单次确认放行范围外概念综述起草（one_time_consent，未改写允许范围策略${
          reasons.length > 0 ? `：${reasons.join("；")}` : ""
        }）`,
        duration_ms: 0,
      },
      this.retentionDays(),
    );
  }

  private retentionDays(): number | undefined {
    try {
      return this.retentionResolver?.();
    } catch {
      return undefined;
    }
  }
}

export interface WikiChunkCallInput {
  readonly conceptId: string;
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly conceptLabel: string;
  readonly knowledgeLines: readonly string[];
  readonly preferencePrefix: string;
  readonly fencedSources: readonly FencedDocumentChunk[];
}

/** 单块综述调用（json_object + 回喂重试 1 次；连续非法抛 502 AI_ENDPOINT_ERROR）。 */
export async function callWikiChunk(
  input: WikiChunkCallInput,
  callLlm: WikiLlmCaller,
  audit: WikiDraftAuditWriter,
  onErrorAudit: (message: string) => void,
): Promise<LlmWikiDraftOutput> {
  const baseMessages = [
    { role: "system" as const, content: WIKI_SYSTEM_PROMPT },
    {
      role: "user" as const,
      content: buildWikiUserMessage({
        conceptLabel: input.conceptLabel,
        knowledgeLines: input.knowledgeLines,
        preferencePrefix: input.preferencePrefix,
        fencedSources: input.fencedSources,
      }),
    },
  ];
  const callArgs = {
    slot: input.slot,
    apiKey: input.apiKey,
    timeoutMs: resolveAiTimeoutMs(),
    responseFormat: { type: "json_object" as const },
  };

  /** ADR-093 四分类判定（截断一票否决，绝不采纳残文）。 */
  const throwIfTruncated = (verdict: { classification: string; detail: string }): void => {
    if (verdict.classification === "truncated") {
      audit.appendLlm(
        input.conceptId,
        input.slot,
        "error",
        `综述输出被端点截断（${verdict.detail}），整单作废`,
        0,
      );
      throw new CheesesError(
        502,
        "AI_OUTPUT_TRUNCATED",
        "模型综述输出被截断，本次起草已取消；可缩小概念要点/出处范围后重试。",
      );
    }
  };

  const attempt = async (
    messages: ReadonlyArray<{ role: "system" | "user" | "assistant"; content: string }>,
    canRetry: boolean,
  ): Promise<
    | { ok: true; value: LlmWikiDraftOutput }
    | { ok: false; canRetry: true; rawContent: string; zodMessage: string }
    | { ok: false; canRetry: false }
  > => {
    let result: AwaitedReturnType;
    try {
      result = await callLlm({ ...callArgs, messages });
    } catch (err) {
      onErrorAudit(`模型端点调用失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    audit.appendLlm(input.conceptId, input.slot, "ok", "综述块调用完成", result.latency_ms, {
      provider: result.provider,
      requestModel: result.request_model,
      responseModel: result.response_model,
      inputTokens: result.input_tokens,
      outputTokens: result.output_tokens,
      finishReason: result.finish_reason,
    });
    const verdict = classifyLlmJsonOutput(result.content, result.finish_reason);
    throwIfTruncated(verdict);
    // unclosed：确定性补齐后重过全量 Schema 硬门
    if (verdict.classification === "unclosed" && verdict.repairedJson !== null) {
      const repairedParse = safeParseWiki(verdict.repairedJson);
      if (repairedParse.ok) {
        audit.appendLlm(input.conceptId, input.slot, "ok", `${verdict.detail}，重过全量硬门`, 0);
        return { ok: true, value: repairedParse.value };
      }
      return canRetry
        ? {
            ok: false,
            canRetry: true,
            rawContent: verdict.repairedJson,
            zodMessage: repairedParse.issue,
          }
        : { ok: false, canRetry: false };
    }
    if (verdict.classification === "malformed") {
      // 畸形（非截断且无法补齐）：按既有语义回喂重试 1 次给端点自纠机会，残文不作采纳依据
      return canRetry
        ? { ok: false, canRetry: true, rawContent: result.content, zodMessage: verdict.detail }
        : { ok: false, canRetry: false };
    }
    const parsed = safeParseWiki(result.content);
    if (parsed.ok) {
      return { ok: true, value: parsed.value };
    }
    return canRetry
      ? { ok: false, canRetry: true, rawContent: result.content, zodMessage: parsed.issue }
      : { ok: false, canRetry: false };
  };

  const first = await attempt(baseMessages, true);
  if (first.ok) {
    return first.value;
  }
  if (!first.canRetry) {
    throw new CheesesError(
      502,
      "AI_ENDPOINT_ERROR",
      "模型综述输出连续 2 次非法，本次起草已取消，请重试。",
    );
  }
  const second = await attempt(
    [
      ...baseMessages,
      { role: "assistant", content: first.rawContent },
      { role: "user", content: buildValidationRetryMessage(first.zodMessage, "wiki") },
    ],
    false,
  );
  if (second.ok) {
    return second.value;
  }
  throw new CheesesError(
    502,
    "AI_ENDPOINT_ERROR",
    "模型综述输出连续 2 次非法，本次起草已取消，请重试。",
  );
}

function safeParseWiki(
  content: string,
): { ok: true; value: LlmWikiDraftOutput } | { ok: false; issue: string } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, issue: "输出不是合法 JSON" };
  }
  const parsed = LlmWikiDraftOutputSchema.safeParse(value);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  return { ok: false, issue: parsed.error.issues[0]?.message ?? "输出不符合 Schema" };
}

type AwaitedReturnType = Awaited<ReturnType<WikiLlmCaller>>;
