import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import {
  adoptHistoryGrounded,
  approveHistory,
  historyBlockedResult,
} from "./discovery-llm-history.js";
import type { ChunkCallUnit, DiscoveryHistorySupplementRef } from "./discovery-run-types.js";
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
 * - `unclosed`：正常结束未闭合 → 确定性补闭合符后重过全量 Zod 硬门（绝不禁跳）；
 * - `truncated`：不回喂残文，缩量重试 1 次；仍截断 → 诚实判块失败（truncated 水位）；
 * - `malformed`：畸形 → 整批作废（不回喂垃圾）；Schema 不合保留回喂重试 1 次（ADR-052）。
 * v3.7 W5：携带补料的块每次实际调用前/返回后/采纳前逐次重核，任一次失效即终止本段
 *（history_blocked）；采纳前并做出站历史确定性核验（见 discovery-llm-history.ts）。
 */

export type DiscoveryLlmCaller = typeof callChatCompletion;

/** 单块调用终态（incomplete_batches / truncated 水位的计数依据）。 */
type ChunkCallStatus =
  | "ok" // 完整直过（含 Schema 回喂重试成功）
  | "repaired" // 正常未闭合补齐后重过硬门成功
  | "reduced_retry" // 截断缩量重试成功（两半均合法）
  | "truncated" // 缩量重试仍截断，诚实作废
  | "invalid" // 畸形 / 连续非法，整批作废
  | "history_blocked"; // W5：历史补料复核失效，本段终止（旧响应与重试全部弃用）

export interface ChunkCallResult {
  readonly status: ChunkCallStatus;
  readonly output: LlmDiscoveryOutput | null;
}

export interface ChunkCallContext {
  readonly slot: Parameters<DiscoveryLlmCaller>[0]["slot"];
  readonly apiKey: string;
  readonly relationTypeLines: readonly string[];
  readonly preferencePrefix: string;
  /**
   * v3.7 W5：历史补料逐次重核——返回重新脱敏的最新出站块（许可、策略、读者、源与
   * 段落任一变化即时生效）；返回 null/缺失重核器 → 携带补料的调用一律终止。
   */
  readonly historyRecheck?: (
    supplement: DiscoveryHistorySupplementRef,
  ) => Promise<DiscoveryHistorySupplementRef | null>;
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

function buildChunkMessages(args: {
  readonly ctx: {
    readonly relationTypeLines: readonly string[];
    readonly preferencePrefix: string;
  };
  readonly groundingReferenceBlock: string;
  readonly historyBlock: string | undefined;
  readonly fencedText: string;
  readonly startLine: number;
  readonly endLine: number;
}): LlmMessage {
  return [
    { role: "system", content: DISCOVERY_SYSTEM_PROMPT },
    {
      role: "user",
      content: buildDiscoveryUserMessage({
        relationTypeDefLines: args.ctx.relationTypeLines,
        preferencePrefix: args.ctx.preferencePrefix,
        groundingReferenceBlock: args.groundingReferenceBlock,
        historyReferenceBlock: args.historyBlock,
        fencedChunks: [
          {
            fenced_text: args.fencedText,
            start_line: args.startLine,
            end_line: args.endLine,
          },
        ],
      }),
    },
  ];
}

export async function callDiscoveryChunk(
  unit: ChunkCallUnit,
  ctx: ChunkCallContext,
  deps: CallDeps,
): Promise<ChunkCallResult> {
  // 首次实际调用前逐次复核。
  const firstApproval = await approveHistory(unit, ctx);
  if (firstApproval.kind === "blocked") return historyBlockedResult(unit, deps);
  const baseMessages = buildChunkMessages({
    ctx,
    groundingReferenceBlock: unit.groundingReferenceBlock,
    historyBlock: firstApproval.kind === "approved" ? firstApproval.block : undefined,
    fencedText: unit.chunk.fed_text,
    startLine: unit.chunk.start_line,
    endLine: unit.chunk.end_line,
  });
  const callArgs: LlmCallArgs = {
    slot: ctx.slot,
    apiKey: ctx.apiKey,
    timeoutMs: resolveAiTimeoutMs(),
    responseFormat: { type: "json_object" },
  };

  const first = await callAndClassify(baseMessages, callArgs, unit, deps);
  // 返回后复核：失效即终止（旧响应弃用，绝不进入回喂重试）。
  const postApproval = await approveHistory(unit, ctx);
  if (postApproval.kind === "blocked") return historyBlockedResult(unit, deps);
  const historyBlock = postApproval.kind === "approved" ? postApproval.block : undefined;

  if (first.verdict.classification === "complete") {
    const schemaOutcome = parseSchemaOutput(first.rawContent, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      return { status: "ok", output: adoptHistoryGrounded(unit, schemaOutcome.value, deps) };
    }
    return retryWithFeedback(
      baseMessages,
      callArgs,
      first.rawContent,
      schemaOutcome.issue,
      unit,
      ctx,
      deps,
      historyBlock,
    );
  }
  if (first.verdict.classification === "unclosed" && first.verdict.repairedJson !== null) {
    const schemaOutcome = parseSchemaOutput(first.verdict.repairedJson, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      deps.auditor.appendLlmAudit(unit, "ok", `${first.verdict.detail}，补齐后重过全量硬门`);
      return { status: "repaired", output: adoptHistoryGrounded(unit, schemaOutcome.value, deps) };
    }
    // 补齐后结构仍不合法：属内容问题，走既有回喂重试（喂补齐文本，绝不喂残文半截语义）
    return retryWithFeedback(
      baseMessages,
      callArgs,
      first.verdict.repairedJson,
      schemaOutcome.issue,
      unit,
      ctx,
      deps,
      historyBlock,
      first.verdict.detail,
    );
  }
  if (first.verdict.classification === "truncated") {
    deps.auditor.appendLlmAudit(unit, "error", `${first.verdict.detail}，按缩量策略拆半重试 1 次`);
    return reducedRetry(unit, ctx, callArgs, deps, historyBlock);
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
  ctx: ChunkCallContext,
  deps: CallDeps,
  historyBlock: string | undefined,
  firstIssueDetail?: string,
): Promise<ChunkCallResult> {
  // 每次回喂重试前逐次复核：失效即终止（不带旧材料重发、不回喂旧回答）。
  const approval = await approveHistory(unit, ctx);
  if (approval.kind === "blocked") return historyBlockedResult(unit, deps);
  const effectiveBlock = approval.kind === "approved" ? approval.block : historyBlock;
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
      return { status: "ok", output: adoptHistoryGrounded(unit, schemaOutcome.value, deps) };
    }
  } else if (second.verdict.classification === "unclosed" && second.verdict.repairedJson !== null) {
    const schemaOutcome = parseSchemaOutput(second.verdict.repairedJson, LlmDiscoveryOutputSchema);
    if (schemaOutcome.ok) {
      deps.auditor.appendLlmAudit(unit, "ok", `${second.verdict.detail}，补齐后重过全量硬门`);
      return { status: "repaired", output: adoptHistoryGrounded(unit, schemaOutcome.value, deps) };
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
 * （严禁静默采纳半截结果，残文绝不回喂）。每个子块调用前逐次复核补料。
 */
async function reducedRetry(
  unit: ChunkCallUnit,
  ctx: ChunkCallContext,
  callArgs: LlmCallArgs,
  deps: CallDeps,
  historyBlock: string | undefined,
): Promise<ChunkCallResult> {
  const halves = splitChunkTextIntoHalves(unit.chunk.verify_text, unit.chunk.start_line);
  if (halves.length < 2) {
    deps.auditor.appendLlmAudit(unit, "error", "输出持续截断且块过小无法拆半，整批诚实作废");
    return { status: "truncated", output: null };
  }
  const outputs: LlmDiscoveryOutput[] = [];
  for (const half of halves) {
    // 每个缩量子块调用前逐次复核（截断路径同样不得携带失效材料）。
    const approval = await approveHistory(unit, ctx);
    if (approval.kind === "blocked") return historyBlockedResult(unit, deps);
    const effectiveBlock = approval.kind === "approved" ? approval.block : historyBlock;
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
    const subMessages = buildChunkMessages({
      ctx,
      groundingReferenceBlock: subUnit.groundingReferenceBlock,
      historyBlock: effectiveBlock,
      fencedText: fenced.fenced_text,
      startLine: half.start_line,
      endLine: half.end_line,
    });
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
    output: adoptHistoryGrounded(
      unit,
      {
        concepts: outputs.flatMap((item) => item.concepts),
        relations: outputs.flatMap((item) => item.relations),
        clusters: outputs.flatMap((item) => item.clusters),
      },
      deps,
    ),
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
