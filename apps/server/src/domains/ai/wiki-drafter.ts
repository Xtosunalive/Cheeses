import { CheesesError, type WikiDraftResponse } from "@cheeses/shared";
import { isFreeBodyEffectivelyEmpty } from "../../core/block-patcher.js";
import { sha256Hex } from "../../core/loader-truth.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";
import { type FencedDocumentChunk, fenceUntrustedDocument } from "./prompt-fence.js";
import {
  type WikiChunkCallInput,
  WikiDraftAuditWriter,
  type WikiLlmCaller,
  callWikiChunk,
} from "./wiki-drafter-support.js";

export type { WikiLlmCaller };

/**
 * LLM Wiki 综述起草（ADR-052，契约 07 §2.2 `POST /api/ai/wiki/draft`；v1.3 ADR-073）：
 * - 仅为已确认概念起草：`format_status=valid` + `core/policy` 的 `ai.interactive` 门禁
 *   （白名单/本机回环直通；范围外 `403 AI_CONSENT_REQUIRED` 支持 `one_time_consent`
 *   单次确认并记审计；黑名单硬拦截 403 不可被确认越过）；生成前磁盘零改动，
 *   草稿仅写 `wiki_drafts` 表（审计与 LLM 调用支撑件见 wiki-drafter-support.ts）；
 * - 出域链路复用发现管线同一纪律：出处摘录过 PII 策略守卫（skip → 拒绝出网并报错）→
 *   占位符围栏 → `json_object` + 回喂重试 1 次 → 回包当次内存还原（0 残留占位符）；
 * - 双指纹 CAS：`draft_sha256 = sha256(draft_markdown)` + `base_file_sha256 =`
 *   草稿生成时概念页磁盘指纹；落盘校验归 Command（`wiki-apply`，VAL-08 verifyWikiDraftCas）。
 */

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
  private readonly audit: WikiDraftAuditWriter;

  constructor(deps: WikiDrafterDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.security = deps.security;
    // 缺省回落真实出网通道（与 DiscoveryPipeline 同款缺省；测试经 deps.callLlm 注入替身），
    // 组合根漏注入绝不允许静默降级为恒 502 stub。
    this.callLlm = deps.callLlm ?? callChatCompletion;
    this.audit = new WikiDraftAuditWriter(deps.store);
  }

  /** 组合根注入审计保留天数读取器。 */
  setAuditRetentionResolver(resolver: (() => number) | null): void {
    this.audit.setRetentionResolver(resolver);
  }

  /**
   * 为指定已确认概念生成只读预览草稿（磁盘零改动；同一概念仅保留最新一份）。
   * v1.3（ADR-073）：统一经 `core/policy.evaluatePolicy` 的 `ai.interactive` 门禁——
   * 白名单或本机回环直通；范围外未带 `oneTimeConsent` 抛 `403 AI_CONSENT_REQUIRED`，
   * 带 `true` 仅放行当次并写 `ai_audit_logs` 单次确认摘要（绝不改写 ontology.yaml）；
   * 黑名单（证据命中 ignore_paths）硬拦截 403，不可被单次确认越过。
   */
  async draftWiki(input: {
    readonly conceptId: string;
    readonly oneTimeConsent?: boolean;
  }): Promise<WikiDraftResponse> {
    const conceptId = input.conceptId;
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
    this.enforceInteractivePolicy(
      conceptId,
      runtime.concept.domain_ids,
      runtime.concept.evidence.map((ev) => ({
        document_id: ev.document_id,
        relative_path: ev.relative_path,
      })),
      slot.base_url,
      input.oneTimeConsent === true,
    );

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
      this.audit.appendPii(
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
    const guardedKnowledgeLines = (guardedSegments[1] ?? "").split(/\r?\n/).filter(Boolean);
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

    const chunkInput: WikiChunkCallInput = {
      conceptId,
      slot,
      apiKey,
      conceptLabel: guardedConceptLabel,
      knowledgeLines: guardedKnowledgeLines,
      preferencePrefix: this.store.getOntology().ai_preferences?.wiki_prompt_prefix ?? "",
      fencedSources,
    };
    const draft = await callWikiChunk(chunkInput, this.callLlm, this.audit, (message) =>
      this.audit.appendLlm(conceptId, slot, "error", message, Date.now() - startedAt),
    );

    // 回包单次统一内存还原（共享唯一序号映射，0 残留 0 串值）
    const draftMarkdown = this.piiGuard
      .restore(draft.draft_markdown.trim(), piiDecision.restore_map)
      .trim();
    if (redactedCount > 0) {
      this.audit.appendPii("ok", conceptId, `自动脱敏 ${redactedCount} 处后发送（回包当次还原）`);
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
    this.audit.appendLlm(conceptId, slot, "ok", "综述草稿生成完成", Date.now() - startedAt);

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

  /**
   * `ai.interactive` 统一策略门禁（事实全部现取，零缓存）：allow 直通；confirm 视
   * `oneTimeConsent` 落「单次确认审计」或抛 403 AI_CONSENT_REQUIRED；deny 硬拦截 403。
   */
  private enforceInteractivePolicy(
    conceptId: string,
    domainIds: readonly string[],
    evidenceDocs: ReadonlyArray<{
      readonly document_id: string;
      readonly relative_path: string;
    }>,
    endpointBaseUrl: string,
    oneTimeConsent: boolean,
  ): void {
    const ontology = this.store.getOntology();
    const { access_policy } = this.store.getAccessPolicyState();
    const decision = evaluatePolicy(
      { kind: "local_owner" },
      "ai.interactive",
      {
        kind: "concept",
        concept_id: conceptId,
        domain_ids: domainIds,
        evidence_docs: evidenceDocs,
      },
      classifyEgress(endpointBaseUrl),
      {
        access_policy,
        ignore_path_prefixes: ontology.ignore_paths.map((entry) => entry.path_prefix),
      },
    );
    if (decision.decision === "confirm") {
      if (!oneTimeConsent) {
        throw new CheesesError(
          403,
          "AI_CONSENT_REQUIRED",
          "该概念的出处证据尚未全部加入「语义编译 → 允许范围」，需要你确认后才能发送至云端模型起草（本次未发出任何内容）。",
          { remediation: decision.remediation },
        );
      }
      this.audit.appendConsent(conceptId, decision.reasons);
      return;
    }
    if (decision.decision === "deny") {
      throw new CheesesError(
        403,
        "AI_SCOPE_FORBIDDEN",
        "该概念的出处证据位于已排除目录（黑名单），已按安全边界硬拦截本次综述起草。",
        { remediation: decision.remediation },
      );
    }
  }
}

// 出场校验门预留：出处摘录已按「原文实存证据」读取（evidence[] 来自真身 frontmatter，
// 字节级可信）；LLM 回包不再回写证据，故此处无需二次核验。
