import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import type { ChunkCallUnit } from "./discovery-run-types.js";
import type { callChatCompletion } from "./llm-client.js";
import {
  type LlmOutputVerdict,
  classifyLlmJsonOutput,
  splitChunkTextIntoHalves,
} from "./llm-output-classify.js";
import { resolveAiTimeoutMs } from "./model-config.js";
import {
  DISCOVERY_SYSTEM_PROMPT,
  type LlmDiscoveryOutput,
  LlmDiscoveryOutputSchema,
  buildDiscoveryUserMessage,
  buildValidationRetryMessage,
  fenceUntrustedDocument,
} from "./prompt-fence.js";

/**
 * M9 发现单块 LLM 调用（ADR-052；M18 ADR-093 四分类截断处置）：
 * - `complete`：零语法错 → 直过全量 Zod 校验（VAL-08 证据硬门由落库侧复核）；
 * - `unclosed`：正常结束未闭合 → 确定性补闭合符后**重过全量 Zod 硬门**（绝不禁跳）；
 * - `truncated`：不回喂残文，缩量重试 1 次（把本块按行均衡拆半重发）；仍截断 →
 *   诚实判块失败（status="truncated"，调用方记 truncated 水位、不推进完成水位）；
 * - `malformed`：畸形 → 整批作废（不回喂垃圾，严禁静默采纳半截结果）；
 * - 结构合法但 Schema 不合的输出保留既有回喂重试 1 次语义（ADR-052）。
 * 调用成败与补齐/截断处置均经审计器落 `ai_audit_logs`（不含正文，仅脱敏元数据）。
 */

export type DiscoveryLlmCaller = typeof callChatCompletion;

/** 单块调用终态（incomplete_batches / truncated 水位的计数依据）。 */
type ChunkCallStatus =
  | "ok" // 完整直过（含 Schema 回喂重试成功）
  | "repaired" // 正常未闭合补齐后重过硬门成功
  | "reduced_retry" // 截断缩量重试成功（两半均合法）
  | "truncated" // 缩量重试仍截断，诚实作废
  | "invalid"; // 畸形 / 连续非法，整批作废

export interface ChunkCallResult {
  readonly status: ChunkCallStatus;
  readonly output: LlmDiscoveryOutput | null;
}

export interface ChunkCallContext {
  readonly slot: Parameters<DiscoveryLlmCaller>[0]["slot"];
  readonly apiKey: string;
  readonly relationTypeLines: readonly string[];
  readonly preferencePrefix: string;
}

type LlmMessage = ReadonlyArray<{ role: "system" | "user" | "assistant"; content: string }>;

interface LlmCallArgs {
  readonly slot: ChunkCallContext["slot"];
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly responseFormat?: { readonly type: "json_object" };
}

interface CallDeps {
  readonly callLlm: DiscoveryLlmCaller;
  readonly auditor: DiscoveryRunAuditor;
}

/** Schema 形态（供测试替身与真实 zod 同形消费）。 */
interface DiscoverySchemaLike {
  safeParse(value: unknown): {
    success: boolean;
    data?: LlmDiscoveryOutput;
    error?: { issues: ReadonlyArray<{ message: string }> };
  };
}

export async function callDiscoveryChunk(
  unit: ChunkCallUnit,
  ctx: ChunkCallContext,
  deps: CallDeps,
): Promise<ChunkCallResult> {
  const baseMessages: LlmMessage = [
    { role: "system", content: DISCOVERY_SYSTEM_PROMPT },
    {
      role: "user",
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
  const callArgs: LlmCallArgs = {
    slot: ctx.slot,
    apiKey: ctx.apiKey,
    timeoutMs: resolveAiTimeoutMs(),
    responseFormat: { type: "json_object" },
  };

  const first = await callAndClassify(baseMessages, callArgs, unit, deps);
  if (first.verdict.classification === "complete") {
    const schemaOutcome = parseSchemaOutput(first.rawContent, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      return { status: "ok", output: schemaOutcome.value };
    }
    return retryWithFeedback(
      baseMessages,
      callArgs,
      first.rawContent,
      schemaOutcome.issue,
      unit,
      deps,
    );
  }
  if (first.verdict.classification === "unclosed" && first.verdict.repairedJson !== null) {
    const schemaOutcome = parseSchemaOutput(first.verdict.repairedJson, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      deps.auditor.appendLlmAudit(unit, "ok", `${first.verdict.detail}，补齐后重过全量硬门`);
      return { status: "repaired", output: schemaOutcome.value };
    }
    // 补齐后结构仍不合法：属内容问题，走既有回喂重试（喂补齐文本，绝不喂残文半截语义）
    return retryWithFeedback(
      baseMessages,
      callArgs,
      first.verdict.repairedJson,
      schemaOutcome.issue,
      unit,
      deps,
      first.verdict.detail,
    );
  }
  if (first.verdict.classification === "truncated") {
    deps.auditor.appendLlmAudit(unit, "error", `${first.verdict.detail}，按缩量策略拆半重试 1 次`);
    return reducedRetry(unit, ctx, callArgs, deps);
  }
  // malformed：整批作废，不回喂
  deps.auditor.appendLlmAudit(unit, "error", first.verdict.detail);
  return { status: "invalid", output: null };
}

/** 回喂重试（仅用于结构合法但 Schema 不合 / 补齐后 Schema 不合；ADR-052 既有语义）。 */
async function retryWithFeedback(
  baseMessages: LlmMessage,
  callArgs: LlmCallArgs,
  rawContent: string,
  zodMessage: string,
  unit: ChunkCallUnit,
  deps: CallDeps,
  firstIssueDetail?: string,
): Promise<ChunkCallResult> {
  const second = await callAndClassify(
    [
      ...baseMessages,
      { role: "assistant", content: rawContent },
      { role: "user", content: buildValidationRetryMessage(zodMessage) },
    ],
    callArgs,
    unit,
    deps,
  );
  if (second.verdict.classification === "complete") {
    const schemaOutcome = parseSchemaOutput(second.rawContent, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      return { status: "ok", output: schemaOutcome.value };
    }
  } else if (second.verdict.classification === "unclosed" && second.verdict.repairedJson !== null) {
    const schemaOutcome = parseSchemaOutput(second.verdict.repairedJson, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      deps.auditor.appendLlmAudit(unit, "ok", `${second.verdict.detail}，补齐后重过全量硬门`);
      return { status: "repaired", output: schemaOutcome.value };
    }
  }
  deps.auditor.appendLlmAudit(
    unit,
    "error",
    `结构化输出连续 2 次非法，整批作废${firstIssueDetail ? `（首次：${firstIssueDetail}）` : ""}`,
  );
  return { status: "invalid", output: null };
}

/**
 * 缩量重试（ADR-093 T3）：把本块按行均衡拆成两个更小的围栏子块各重发 1 次（每半批
 * 期望产出更短）；两半均合法才合并采纳，任一半仍截断/畸形 → 整块诚实作废
 * （严禁静默采纳半截结果，残文绝不回喂）。
 */
async function reducedRetry(
  unit: ChunkCallUnit,
  ctx: ChunkCallContext,
  callArgs: LlmCallArgs,
  deps: CallDeps,
): Promise<ChunkCallResult> {
  const halves = splitChunkTextIntoHalves(unit.chunk.verify_text, unit.chunk.start_line);
  if (halves.length < 2) {
    deps.auditor.appendLlmAudit(unit, "error", "输出持续截断且块过小无法拆半，整批诚实作废");
    return { status: "truncated", output: null };
  }
  const outputs: LlmDiscoveryOutput[] = [];
  for (const half of halves) {
    const fenced = fenceUntrustedDocument({
      content: half.text,
      document_label: "笔记（缩量重试子块，行号仍为原文绝对行号）",
      start_line: half.start_line,
    });
    const subUnit: ChunkCallUnit = {
      documentId: unit.documentId,
      chunk: {
        start_line: half.start_line,
        end_line: half.end_line,
        fed_text: fenced.fenced_text,
        verify_text: half.text,
      },
      groundingReferenceBlock: unit.groundingReferenceBlock,
      restoreMap: unit.restoreMap,
    };
    const subMessages: LlmMessage = [
      { role: "system", content: DISCOVERY_SYSTEM_PROMPT },
      {
        role: "user",
        content: buildDiscoveryUserMessage({
          relationTypeDefLines: ctx.relationTypeLines,
          preferencePrefix: ctx.preferencePrefix,
          groundingReferenceBlock: subUnit.groundingReferenceBlock,
          fencedChunks: [
            {
              fenced_text: fenced.fenced_text,
              start_line: half.start_line,
              end_line: half.end_line,
            },
          ],
        }),
      },
    ];
    const attempt = await callAndClassify(subMessages, callArgs, subUnit, deps);
    const schemaOutcome =
      attempt.verdict.classification === "complete"
        ? parseSchemaOutput(attempt.rawContent, LlmDiscoveryOutputSchema)
        : attempt.verdict.classification === "unclosed" && attempt.verdict.repairedJson !== null
          ? parseSchemaOutput(attempt.verdict.repairedJson, LlmDiscoveryOutputSchema)
          : { ok: false as const, issue: attempt.verdict.detail };
    if (!schemaOutcome.ok) {
      deps.auditor.appendLlmAudit(
        unit,
        "error",
        `缩量重试子块（L${half.start_line}-L${half.end_line}）仍${attempt.verdict.classification === "truncated" ? "截断" : "非法"}，整块诚实作废、不推进完成水位`,
      );
      return { status: "truncated", output: null };
    }
    outputs.push(schemaOutcome.value);
  }
  deps.auditor.appendLlmAudit(unit, "ok", "输出截断经缩量拆半重试成功，两子块全量过硬门合并");
  return {
    status: "reduced_retry",
    output: {
      concepts: outputs.flatMap((item) => item.concepts),
      relations: outputs.flatMap((item) => item.relations),
      clusters: outputs.flatMap((item) => item.clusters),
    },
  };
}

interface ClassifiedCallOutcome {
  readonly verdict: LlmOutputVerdict;
  readonly rawContent: string;
}

/** 单次调用 + 四分类（端点异常照旧上抛；调用结果先落审计）。 */
async function callAndClassify(
  messages: LlmMessage,
  callArgs: LlmCallArgs,
  unit: ChunkCallUnit,
  deps: CallDeps,
): Promise<ClassifiedCallOutcome> {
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
  const verdict = classifyLlmJsonOutput(result.content, result.finish_reason);
  return { verdict, rawContent: result.content };
}

function parseSchemaOutput(
  content: string,
  schema: DiscoverySchemaLike,
): { ok: true; value: LlmDiscoveryOutput } | { ok: false; issue: string } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, issue: "输出不是合法 JSON" };
  }
  const parsed = schema.safeParse(value);
  if (parsed.success && parsed.data !== undefined) {
    return { ok: true, value: parsed.data };
  }
  return { ok: false, issue: parsed.error?.issues[0]?.message ?? "输出不符合 Schema" };
}
