import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import type { ChunkCallUnit } from "./discovery-run-types.js";
import type { callChatCompletion } from "./llm-client.js";
import { resolveAiTimeoutMs } from "./model-config.js";
import {
  DISCOVERY_SYSTEM_PROMPT,
  type LlmDiscoveryOutput,
  LlmDiscoveryOutputSchema,
  buildDiscoveryUserMessage,
  buildValidationRetryMessage,
} from "./prompt-fence.js";

/**
 * M9 发现单块 LLM 调用（ADR-052；从 discovery-pipeline 拆出保持单文件 ≤400 行）：
 * `json_object` + 首次结构化校验失败回喂重试 1 次（仍失败整批作废返回 null）；
 * 调用成败均经审计器落 `ai_audit_logs`（不含正文，仅脱敏元数据）。
 */

export type DiscoveryLlmCaller = typeof callChatCompletion;

export interface ChunkCallContext {
  readonly slot: Parameters<DiscoveryLlmCaller>[0]["slot"];
  readonly apiKey: string;
  readonly relationTypeLines: readonly string[];
  readonly preferencePrefix: string;
}

export async function callDiscoveryChunk(
  unit: ChunkCallUnit,
  ctx: ChunkCallContext,
  deps: { readonly callLlm: DiscoveryLlmCaller; readonly auditor: DiscoveryRunAuditor },
): Promise<LlmDiscoveryOutput | null> {
  const baseMessages = [
    { role: "system" as const, content: DISCOVERY_SYSTEM_PROMPT },
    {
      role: "user" as const,
      content: buildDiscoveryUserMessage({
        relationTypeDefLines: ctx.relationTypeLines,
        preferencePrefix: ctx.preferencePrefix,
        groundingReferenceBlock: unit.groundingReferenceBlock,
        fencedChunks: [
          {
            fenced_text: unit.chunk.fed_text,
            start_line: unit.chunk.start_line,
            end_line: unit.chunk.end_line,
          },
        ],
      }),
    },
  ];
  const callArgs = {
    slot: ctx.slot,
    apiKey: ctx.apiKey,
    timeoutMs: resolveAiTimeoutMs(),
    responseFormat: { type: "json_object" as const },
  };
  const first = await parseLlmJson(
    baseMessages,
    callArgs,
    LlmDiscoveryOutputSchema,
    unit,
    true,
    deps,
  );
  if (first.ok) {
    return first.value;
  }
  if (!first.canRetry) {
    deps.auditor.appendLlmAudit(unit, "error", "模型返回连续非法，本批提案整批作废");
    return null;
  }
  const second = await parseLlmJson(
    [
      ...baseMessages,
      { role: "assistant" as const, content: first.rawContent },
      { role: "user" as const, content: buildValidationRetryMessage(first.zodMessage) },
    ],
    callArgs,
    LlmDiscoveryOutputSchema,
    unit,
    false,
    deps,
  );
  if (second.ok) {
    return second.value;
  }
  deps.auditor.appendLlmAudit(unit, "error", "结构化输出连续 2 次非法，整批作废");
  return null;
}

async function parseLlmJson<T>(
  messages: ReadonlyArray<{ role: "system" | "user" | "assistant"; content: string }>,
  callArgs: {
    readonly slot: Parameters<DiscoveryLlmCaller>[0]["slot"];
    readonly apiKey: string;
    readonly timeoutMs?: number;
    readonly responseFormat?: { readonly type: "json_object" };
  },
  schema: {
    safeParse(value: unknown): {
      success: boolean;
      data?: T;
      error?: { issues: ReadonlyArray<{ message: string }> };
    };
  },
  unit: ChunkCallUnit,
  canRetry: boolean,
  deps: { readonly callLlm: DiscoveryLlmCaller; readonly auditor: DiscoveryRunAuditor },
): Promise<
  | { ok: true; value: T }
  | { ok: false; canRetry: true; rawContent: string; zodMessage: string }
  | { ok: false; canRetry: false }
> {
  let result: Awaited<ReturnType<DiscoveryLlmCaller>>;
  try {
    result = await deps.callLlm({ ...callArgs, messages });
  } catch (err) {
    deps.auditor.appendLlmAudit(
      unit,
      "error",
      `模型端点调用失败：${err instanceof Error ? err.message : String(err)}`,
    );
    throw err;
  }
  deps.auditor.appendLlmAuditWithResult(unit, result, "ok");
  let value: unknown;
  try {
    value = JSON.parse(result.content);
  } catch {
    return canRetry
      ? { ok: false, canRetry: true, rawContent: result.content, zodMessage: "输出不是合法 JSON" }
      : { ok: false, canRetry: false };
  }
  const parsed = schema.safeParse(value);
  if (parsed.success && parsed.data !== undefined) {
    return { ok: true, value: parsed.data };
  }
  return canRetry
    ? {
        ok: false,
        canRetry: true,
        rawContent: result.content,
        zodMessage: parsed.error?.issues[0]?.message ?? "输出不符合 Schema",
      }
    : { ok: false, canRetry: false };
}
