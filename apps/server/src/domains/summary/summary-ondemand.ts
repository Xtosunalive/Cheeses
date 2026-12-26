import type { AuthContext, ContextLayerDetailLevel, ContextLayerSummary } from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import {
  type PiiGuard,
  type callChatCompletion,
  computePiiPolicyHash,
  resolveEffectiveModelConfig,
} from "../ai/index.js";
import { resolveVerifiedPassageContext } from "./summary-ground-truth.js";
import { buildSummaryInFlightKey, isChatSlotReadyForOnDemand } from "./summary-ondemand-pure.js";
import { runOnDemandGeneration } from "./summary-ondemand-runner.js";
import {
  SUMMARY_PROMPT_VERSION,
  buildContextLayerSummaryPayload,
  buildEmptyContextLayerSummary,
  isSummaryCacheFresh,
  parseFactsJson,
} from "./summary-pure.js";

export interface SummaryOnDemandDeps {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly piiGuard: PiiGuard;
  readonly libraryRealDir: string;
  readonly libraryId: string;
  readonly chatCompletion?: typeof callChatCompletion;
}

function projectDetailLevel(
  summary: ContextLayerSummary,
  detailLevel: ContextLayerDetailLevel,
  excerpt: string,
  noMatchPassageId: string,
): ContextLayerSummary {
  if (summary.status === "no_match") {
    return buildEmptyContextLayerSummary(noMatchPassageId, "no_match", detailLevel);
  }
  const base: ContextLayerSummary =
    detailLevel === "l0" ? { ...summary, l1_facts: [] } : { ...summary };
  return detailLevel === "l2" ? { ...base, l2_excerpt: excerpt } : base;
}

/**
 * 原段 L0/L1/L2 按需即时 AI 摘要服务（v3.10 W3 / ADR-132）：
 * - 强鉴权 + 原文真身核对 + 孤儿行清理；
 * - 哈希缓存命中 0 LLM 调用；同段并发单飞去重；
 * - 严禁写入 collab.sqlite、本体真身、TALOS 或 hash_audit_entries。
 */
export class SummaryOnDemandService {
  private disposed = false;
  private readonly inFlight = new Map<string, Promise<ContextLayerSummary>>();

  constructor(private readonly deps: SummaryOnDemandDeps) {}

  dispose(): void {
    this.disposed = true;
    this.inFlight.clear();
  }

  private isWritable(): boolean {
    return !this.disposed && Boolean(this.deps.summaryOps) && !this.deps.summaryOps!.isClosed();
  }

  async generatePassageSummary(
    passageId: string,
    auth: AuthContext,
    options?: { readonly detailLevel?: ContextLayerDetailLevel; readonly force?: boolean },
  ): Promise<ContextLayerSummary> {
    const detailLevel = options?.detailLevel ?? "l1";
    const force = options?.force ?? false;
    if (this.disposed) {
      return buildEmptyContextLayerSummary(passageId, "no_match", detailLevel);
    }
    return this.generateForPassage(passageId, passageId, auth, detailLevel, force);
  }

  async generateDocumentSummaryAtLine(
    documentId: string,
    lineNo: number,
    auth: AuthContext,
    options?: { readonly force?: boolean },
  ): Promise<ContextLayerSummary> {
    const force = options?.force ?? false;
    if (this.disposed || !Number.isInteger(lineNo) || lineNo < 1) {
      return buildEmptyContextLayerSummary("", "no_match", "l0");
    }
    const passage = this.deps.store.passages?.listByDocumentRange(documentId, lineNo, lineNo)[0];
    if (!passage) {
      return buildEmptyContextLayerSummary("", "no_match", "l0");
    }
    return this.generateForPassage(passage.passage_id, "", auth, "l0", force);
  }

  private async generateForPassage(
    passageId: string,
    noMatchPassageId: string,
    auth: AuthContext,
    detailLevel: ContextLayerDetailLevel,
    force: boolean,
  ): Promise<ContextLayerSummary> {
    const verified = resolveVerifiedPassageContext({
      passageId,
      store: this.deps.store,
      summaryOps: this.deps.summaryOps,
      libraryRealDir: this.deps.libraryRealDir,
      readOnly: !this.isWritable(),
      isVisible: (doc, ignorePaths) => isDocumentVisibleToActor(doc, auth, ignorePaths),
    });
    if (verified.status !== "ok") {
      return buildEmptyContextLayerSummary(noMatchPassageId, "no_match", detailLevel);
    }
    const { citation, source } = verified;

    if (this.isWritable()) {
      const activeRows =
        this.deps.store.passages?.listByDocumentRange(
          citation.document_id,
          1,
          Number.MAX_SAFE_INTEGER,
        ) ?? [];
      this.deps.summaryOps!.pruneOrphanSummariesForDocument(
        citation.document_id,
        new Set(activeRows.map((row) => row.passage_id)),
      );
    }

    const { slot, apiKey } = resolveEffectiveModelConfig(
      "chat",
      this.deps.localSecurity.getAiModelsConfig(),
    );
    const promptVer = SUMMARY_PROMPT_VERSION;
    if (!isChatSlotReadyForOnDemand(slot)) {
      return buildContextLayerSummaryPayload({
        passageId,
        citation,
        contentHash: source.contentHash,
        excerpt: source.excerpt,
        status: "unauthorized",
        l0: null,
        l1Facts: [],
        modelId: slot.model || null,
        promptVer,
        updatedAt: null,
        errorMessage: null,
        retryable: false,
        detailLevel,
      });
    }

    const piiPolicyHash = computePiiPolicyHash(this.deps.localSecurity.getPiiConfig());
    if (!force && this.isWritable()) {
      const cached = this.deps.summaryOps!.getSummary(passageId, slot.model, promptVer);
      if (
        cached &&
        isSummaryCacheFresh(
          {
            contentHash: cached.content_hash,
            passageHash: cached.passage_hash,
            startLine: cached.start_line,
            endLine: cached.end_line,
            modelId: cached.model_id,
            promptVer: cached.prompt_ver,
            piiPolicyHash: cached.pii_policy_hash,
            status: cached.status,
          },
          {
            contentHash: source.contentHash,
            passageHash: citation.passage_hash,
            startLine: citation.start_line,
            endLine: citation.end_line,
            modelId: slot.model,
            promptVer,
            piiPolicyHash,
          },
        )
      ) {
        return buildContextLayerSummaryPayload({
          passageId,
          citation,
          contentHash: source.contentHash,
          excerpt: source.excerpt,
          status: "ready",
          l0: cached.l0_text,
          l1Facts: parseFactsJson(cached.l1_facts_json),
          modelId: cached.model_id,
          promptVer: cached.prompt_ver,
          updatedAt: cached.updated_at,
          errorMessage: null,
          retryable: false,
          detailLevel,
        });
      }
    }

    const flightKey = buildSummaryInFlightKey({
      libraryId: this.deps.libraryId,
      passageId,
      contentHash: source.contentHash,
      modelId: slot.model,
      promptVer,
      piiPolicyHash,
    });
    let promise = this.inFlight.get(flightKey);
    if (!promise) {
      promise = runOnDemandGeneration({
        flightKey,
        passageId,
        citation,
        source,
        slot,
        apiKey,
        promptVer,
        piiPolicyHash,
        piiGuard: this.deps.piiGuard,
        chatCompletion: this.deps.chatCompletion,
        store: {
          summaryOps: this.deps.summaryOps,
          store: this.deps.store,
          localSecurity: this.deps.localSecurity,
          isWritable: () => this.isWritable(),
        },
      }).finally(() => {
        if (this.inFlight.get(flightKey) === promise) this.inFlight.delete(flightKey);
      });
      this.inFlight.set(flightKey, promise);
    }
    const result = await promise;
    return projectDetailLevel(result, detailLevel, source.excerpt, noMatchPassageId);
  }
}
