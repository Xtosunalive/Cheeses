import { type AiModelSlot, CheesesError, type WikiDraftResponse } from "@cheeses/shared";
import { isFreeBodyEffectivelyEmpty } from "../../core/block-patcher.js";
import { sha256Hex } from "../../core/loader-truth.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveAiTimeoutMs, resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";
import {
  type FencedDocumentChunk,
  type LlmWikiDraftOutput,
  LlmWikiDraftOutputSchema,
  WIKI_SYSTEM_PROMPT,
  buildValidationRetryMessage,
  buildWikiUserMessage,
  fenceUntrustedDocument,
} from "./prompt-fence.js";

/**
 * LLM Wiki 综述起草（ADR-052，契约 07 §2.2 `POST /api/ai/wiki/draft`）：
 * - 仅为已确认概念起草：`format_status=valid` + 全所属域授权（`ai_accessible_all=1`，
 *   未授权 403 Fail-Closed）；生成前磁盘零改动，草稿仅写 `wiki_drafts` 表；
 * - 出域链路复用发现管线同一纪律：出处摘录过 PII 策略守卫（skip → 403? 不——wiki 起草
 *   命中 skip 策略时同样拒绝出网并报错）→ 占位符围栏 → `json_object` + 回喂重试 1 次
 *   → 回包当次内存还原（0 残留占位符）；
 * - 双指纹 CAS：`draft_sha256 = sha256(draft_markdown)` + `base_file_sha256 =`
 *   草稿生成时概念页磁盘指纹；落盘校验归 Command（`wiki-apply`，VAL-08 verifyWikiDraftCas）。
 */

export type WikiLlmCaller = typeof callChatCompletion;

export interface WikiDrafterDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly security?: LocalSecurityManager;
  readonly callLlm?: WikiLlmCaller;
}

export class WikiDrafter {
  private readonly store: ReadModelStore;
  private readonly piiGuard: PiiGuard;
  private readonly security: LocalSecurityManager | undefined;
  private readonly callLlm: WikiLlmCaller;
  private auditRetentionResolver: (() => number) | null = null;

  constructor(deps: WikiDrafterDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.security = deps.security;
    this.callLlm = deps.callLlm ?? callChatCompletion;
  }

  /** 组合根注入审计保留天数读取器。 */
  setAuditRetentionResolver(resolver: (() => number) | null): void {
    this.auditRetentionResolver = resolver;
  }

  /** 为指定已确认概念生成只读预览草稿（磁盘零改动；同一概念仅保留最新一份）。 */
  async draftWiki(conceptId: string): Promise<WikiDraftResponse> {
    const { slot, apiKey } = resolveEffectiveModelConfig(
      "wiki",
      this.security?.getAiModelsConfig(),
    );
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "尚未配置综述起草模型，请先在「设置 → 模型」完成配置后再起草综述。",
        {
          details: [{ field: "CHEESES_AI_WIKI_BASE_URL", message: "综述槽位未配置" }],
          remediation: "请前往「设置 → 模型」配置统一默认模型或综述起草模型并测试连通。",
        },
      );
    }
    const runtime = this.store.getConceptById(conceptId);
    if (
      !runtime ||
      runtime.concept.certification !== "certified" ||
      runtime.concept.lifecycle !== "active" ||
      runtime.concept.format_status !== "valid"
    ) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的已确认概念，请刷新后重试。");
    }
    if (runtime.ai_accessible_all !== 1) {
      throw new CheesesError(
        403,
        "AI_SCOPE_FORBIDDEN",
        "该概念所属知识域未开放云端处理，已按授权边界拦截本次综述起草。",
        {
          remediation: "请先在「设置 → 知识域」为概念所属逻辑域开启「允许 AI / MCP 访问」。",
        },
      );
    }

    const runId = crypto.randomUUID();
    const startedAt = Date.now();

    const rawKnowledgeLines = [
      `概念名：${runtime.concept.name}`,
      runtime.concept.aliases.length > 0 ? `别名：${runtime.concept.aliases.join("、")}` : "",
      `简介：${runtime.concept.summary}`,
      runtime.concept.tags.length > 0 ? `标签：${runtime.concept.tags.join("、")}` : "",
      ...Object.entries(runtime.concept.properties).map(
        ([key, value]) => `属性 ${key}：${String(value)}`,
      ),
      ...runtime.concept.key_points.map((point, idx) => `要点 ${idx + 1}：${point}`),
    ].filter((line) => line.length > 0);

    // P0-2：将概念标题、结构化要点与全部出处摘录合入单次 PII 守卫调用（0 明文泄露 +
    // 共享单调序号空间绝不撞号串值；skip 模式任一命中即整单 0 出网）。
    const separator = `\n<<<WIKI_SEG_${crypto.randomUUID().slice(0, 8)}>>>\n`;
    const segments = [
      runtime.concept.name,
      rawKnowledgeLines.join("\n"),
      ...runtime.concept.evidence.map((ev) => ev.excerpt),
    ];
    const piiDecision = this.piiGuard.guard(segments.join(separator), slot.base_url);
    if (piiDecision.action === "skip") {
      this.appendPiiAudit(
        "skipped",
        conceptId,
        `概念或出处含敏感项按策略跳过（${piiDecision.hit_summary}）`,
      );
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "概念要点或出处按隐私策略跳过出域，本次综述起草已取消（可在「设置 → 隐私保护」调整处置方式）。",
      );
    }
    const guardedSegments = piiDecision.text.split(separator);
    const guardedConceptLabel = guardedSegments[0] ?? runtime.concept.name;
    const guardedKnowledgeLines = (guardedSegments[1] ?? "").split("\n").filter(Boolean);
    const fencedSources: FencedDocumentChunk[] = runtime.concept.evidence.map((evidence, idx) => {
      const doc = this.store.getDocumentById(evidence.document_id);
      const sourceLabel = doc?.document.title ?? evidence.relative_path;
      const guardedExcerpt = guardedSegments[idx + 2] ?? "";
      return fenceUntrustedDocument({
        content: guardedExcerpt,
        document_label: `出处《${sourceLabel}》 ${evidence.locator}`,
        start_line: 1,
      });
    });
    const redactedCount = piiDecision.action === "redact" ? piiDecision.hit_count : 0;

    const preferencePrefix = this.store.getOntology().ai_preferences?.wiki_prompt_prefix ?? "";
    const draft = await this.callWikiChunk(
      {
        conceptId,
        slot,
        apiKey,
        conceptLabel: guardedConceptLabel,
        knowledgeLines: guardedKnowledgeLines,
        preferencePrefix,
        fencedSources,
      },
      (message) => {
        this.appendLlmAudit(conceptId, slot, "error", message, Date.now() - startedAt);
      },
    );

    // 回包单次统一内存还原（共享唯一序号映射，0 残留 0 串值）
    const draftMarkdown = this.piiGuard
      .restore(draft.draft_markdown.trim(), piiDecision.restore_map)
      .trim();
    if (redactedCount > 0) {
      this.appendPiiAudit("ok", conceptId, `自动脱敏 ${redactedCount} 处后发送（回包当次还原）`);
    }

    const draftId = crypto.randomUUID();
    const draftSha256 = sha256Hex(draftMarkdown);
    const suggestedMode: "fill" | "append" = isFreeBodyEffectivelyEmpty(runtime.free_body_markdown)
      ? "fill"
      : "append";
    this.store.upsertWikiDraft({
      draft_id: draftId,
      concept_id: conceptId,
      run_id: runId,
      draft_markdown: draftMarkdown,
      draft_sha256: draftSha256,
      base_file_sha256: runtime.file_sha256,
      suggested_mode: suggestedMode,
      created_at: new Date().toISOString(),
    });
    this.appendLlmAudit(conceptId, slot, "ok", "综述草稿生成完成", Date.now() - startedAt);

    return {
      draft_id: draftId,
      draft_markdown: draftMarkdown,
      draft_sha256: draftSha256,
      base_file_sha256: runtime.file_sha256,
      suggested_mode: suggestedMode,
    };
  }

  /** 放弃并删除未落盘草稿（仅改 SQLite；草稿不存在同样幂等成功）。 */
  discardDraft(conceptId: string): { discarded: true } {
    const draft = this.store.getWikiDraftByConcept(conceptId);
    if (draft) {
      this.store.deleteWikiDraft(draft.draft_id);
    }
    return { discarded: true };
  }

  private async callWikiChunk(
    input: {
      readonly conceptId: string;
      readonly slot: AiModelSlot;
      readonly apiKey: string;
      readonly conceptLabel: string;
      readonly knowledgeLines: readonly string[];
      readonly preferencePrefix: string;
      readonly fencedSources: readonly FencedDocumentChunk[];
    },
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

    const attempt = async (
      messages: ReadonlyArray<{ role: "system" | "user" | "assistant"; content: string }>,
      canRetry: boolean,
    ): Promise<
      | { ok: true; value: LlmWikiDraftOutput }
      | { ok: false; canRetry: true; rawContent: string; zodMessage: string }
      | { ok: false; canRetry: false }
    > => {
      let result: Awaited<ReturnType<WikiLlmCaller>>;
      try {
        result = await this.callLlm({ ...callArgs, messages });
      } catch (err) {
        onErrorAudit(`模型端点调用失败：${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
      this.appendLlmAudit(input.conceptId, input.slot, "ok", "综述块调用完成", result.latency_ms, {
        provider: result.provider,
        requestModel: result.request_model,
        responseModel: result.response_model,
        inputTokens: result.input_tokens,
        outputTokens: result.output_tokens,
        finishReason: result.finish_reason,
      });
      let value: unknown;
      try {
        value = JSON.parse(result.content);
      } catch {
        return canRetry
          ? {
              ok: false,
              canRetry: true,
              rawContent: result.content,
              zodMessage: "输出不是合法 JSON",
            }
          : { ok: false, canRetry: false };
      }
      const parsed = LlmWikiDraftOutputSchema.safeParse(value);
      if (parsed.success) {
        return { ok: true, value: parsed.data };
      }
      return canRetry
        ? {
            ok: false,
            canRetry: true,
            rawContent: result.content,
            zodMessage: parsed.error.issues[0]?.message ?? "输出不符合 Schema",
          }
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
        { role: "assistant" as const, content: first.rawContent },
        { role: "user" as const, content: buildValidationRetryMessage(first.zodMessage, "wiki") },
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

  // 出场校验门预留：出处摘录已按「原文实存证据」读取（evidence[] 来自真身 frontmatter，
  // 字节级可信）；LLM 回包不再回写证据，故此处无需二次核验。

  private appendLlmAudit(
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
      this.auditRetentionDays(),
    );
  }

  private appendPiiAudit(status: "ok" | "skipped", conceptId: string, detailSummary: string): void {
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
      this.auditRetentionDays(),
    );
  }

  private auditRetentionDays(): number | undefined {
    try {
      return this.auditRetentionResolver?.();
    } catch {
      return undefined;
    }
  }
}
