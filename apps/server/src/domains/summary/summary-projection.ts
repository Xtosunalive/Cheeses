import type {
  AuthContext,
  ContextLayerCitation,
  ContextLayerDetailLevel,
  ContextLayerSummary,
  IgnorePathEntry,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { computePiiPolicyHash, resolveEffectiveModelConfig } from "../ai/index.js";
import {
  deletePassageSummaryCache,
  resolveVerifiedPassageContext,
} from "./summary-ground-truth.js";
import {
  SUMMARY_PROMPT_VERSION,
  buildContextLayerSummaryPayload,
  buildEmptyContextLayerSummary,
  deriveContextLayerStatus,
  isSummaryCacheFresh,
  parseFactsJson,
} from "./summary-pure.js";

export interface SummaryProjectionDeps {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly libraryRealDir: string;
  readonly readOnly?: boolean;
}

export class SummaryProjectionService {
  constructor(private readonly deps: SummaryProjectionDeps) {}

  getPassageSummary(
    passageId: string,
    auth: AuthContext,
    detailLevel: ContextLayerDetailLevel = "l1",
  ): ContextLayerSummary {
    const resolved = this.resolveVerifiedPassage(passageId, (doc, ignorePaths) =>
      isDocumentVisibleToActor(doc, auth, ignorePaths),
    );
    if (resolved.status !== "ok") {
      return buildEmptyContextLayerSummary(passageId, resolved.status, detailLevel);
    }
    const { citation, source, cached, summaryStatus, modelId } = resolved;
    return this.buildSummaryPayload({
      passageId,
      citation,
      source,
      cached,
      status: summaryStatus,
      modelId,
      detailLevel,
    });
  }

  getDocumentSummaryAtLine(
    documentId: string,
    lineNo: number,
    auth: AuthContext,
  ): ContextLayerSummary {
    const hit = this.resolveVerifiedAtLine(documentId, lineNo, auth);
    if (!hit) return buildEmptyContextLayerSummary("", "no_match", "l0");
    return this.buildSummaryPayload({
      passageId: hit.passageId,
      citation: hit.citation,
      source: hit.source,
      cached: hit.cached,
      status: hit.summaryStatus,
      modelId: hit.modelId,
      detailLevel: "l0",
    });
  }

  getReadyL0AtLine(documentId: string, lineNo: number, actor?: ActorFilter): string | null {
    const hit = this.resolveVerifiedAtLine(documentId, lineNo, actor);
    if (!hit || hit.summaryStatus !== "ready" || !hit.cached) return null;
    const text = hit.cached.l0_text.trim();
    return text.length > 0 ? text : null;
  }

  private resolveVerifiedAtLine(documentId: string, lineNo: number, actor?: ActorFilter) {
    if (!Number.isInteger(lineNo) || lineNo < 1) return null;
    const passage = this.deps.store.passages?.listByDocumentRange(documentId, lineNo, lineNo)[0];
    if (!passage) return null;
    const resolved = this.resolveVerifiedPassage(passage.passage_id, (doc, ignorePaths) =>
      isDocumentVisibleToActor(doc, actor, ignorePaths),
    );
    return resolved.status === "ok" ? { ...resolved, passageId: passage.passage_id } : null;
  }

  getMcpPassageSummary(
    passageId: string,
    detailLevel: ContextLayerDetailLevel,
    isDocAllowed: (relativePath: string, docId: string) => boolean,
  ): ContextLayerSummary | null {
    const resolved = this.resolveVerifiedPassage(
      passageId,
      (doc) =>
        !doc.document.author_user_id && isDocAllowed(doc.document.relative_path, doc.document.id),
    );
    if (resolved.status !== "ok") return null;

    const { citation, source, cached, summaryStatus, modelId } = resolved;
    return this.buildSummaryPayload({
      passageId,
      citation,
      source,
      cached,
      status: summaryStatus,
      modelId,
      detailLevel,
    });
  }

  private resolveVerifiedPassage(
    passageId: string,
    isVisible: (
      doc: NonNullable<ReturnType<ReadModelStore["getDocumentById"]>>,
      ignorePaths: readonly IgnorePathEntry[],
    ) => boolean,
  ) {
    const verified = resolveVerifiedPassageContext({
      passageId,
      store: this.deps.store,
      summaryOps: this.deps.summaryOps,
      libraryRealDir: this.deps.libraryRealDir,
      readOnly: this.deps.readOnly,
      isVisible,
    });
    if (verified.status !== "ok") return { status: "no_match" as const };
    const {
      cached,
      status: summaryStatus,
      modelId,
    } = this.evaluateSummaryState(passageId, verified.citation, verified.source.contentHash);
    return {
      status: "ok" as const,
      citation: verified.citation,
      source: verified.source,
      cached,
      summaryStatus,
      modelId,
      ignorePaths: verified.ignorePaths,
    };
  }

  private buildSummaryPayload(params: {
    readonly passageId: string;
    readonly citation: ContextLayerCitation;
    readonly source: { readonly contentHash: string; readonly excerpt: string };
    readonly cached: ReturnType<VectorsSummaryOps["getSummary"]>;
    readonly status: ContextLayerSummary["status"];
    readonly modelId: string;
    readonly detailLevel: ContextLayerDetailLevel;
  }): ContextLayerSummary {
    const { passageId, citation, source, cached, status, modelId, detailLevel } = params;
    const isReady = status === "ready" && cached !== null;
    const isFailed = status === "failed";
    const errMsg = cached?.error_message ?? "summary_generation_failed";
    return buildContextLayerSummaryPayload({
      passageId,
      citation,
      contentHash: source.contentHash,
      excerpt: source.excerpt,
      status,
      l0: isReady ? cached.l0_text : null,
      l1Facts: isReady && detailLevel !== "l0" ? parseFactsJson(cached.l1_facts_json) : [],
      modelId: cached?.model_id ?? (modelId || null),
      promptVer: cached?.prompt_ver ?? SUMMARY_PROMPT_VERSION,
      updatedAt: isReady || isFailed ? (cached?.updated_at ?? null) : null,
      errorMessage: isFailed ? errMsg : null,
      retryable: isFailed && errMsg !== "pii_blocked" && errMsg !== "pii_guard_failed",
      detailLevel,
    });
  }

  private evaluateSummaryState(
    passageId: string,
    citation: ContextLayerCitation,
    contentHash: string,
  ) {
    const modelId = resolveEffectiveModelConfig("chat", this.deps.localSecurity.getAiModelsConfig())
      .slot.model;
    const promptVer = SUMMARY_PROMPT_VERSION;

    const piiPolicyHash = computePiiPolicyHash(this.deps.localSecurity.getPiiConfig());
    const cached =
      modelId && this.deps.summaryOps && !this.deps.summaryOps.isClosed()
        ? this.deps.summaryOps.getSummary(passageId, modelId, promptVer)
        : null;
    const identityMatches =
      cached !== null &&
      isSummaryCacheFresh(
        {
          contentHash: cached.content_hash,
          passageHash: cached.passage_hash,
          startLine: cached.start_line,
          endLine: cached.end_line,
          modelId: cached.model_id,
          promptVer: cached.prompt_ver,
          piiPolicyHash: cached.pii_policy_hash,
          status: "ready",
        },
        {
          contentHash,
          passageHash: citation.passage_hash,
          startLine: citation.start_line,
          endLine: citation.end_line,
          modelId,
          promptVer,
          piiPolicyHash,
        },
      );
    const cacheFresh = identityMatches && cached.status === "ready";
    if (cached && !identityMatches) this.delPassage(passageId);

    const cachedStatus =
      identityMatches && (cached.status === "ready" || cached.status === "failed")
        ? cached.status
        : null;
    const status = deriveContextLayerStatus({
      passageExists: true,
      readerAuthorized: true,
      groundTruthValid: true,
      cacheFresh,
      cachedStatus,
      isGenerating: false,
      summaryEnabled: true,
    });
    return { cached, status, modelId };
  }

  private delPassage(passageId: string): void {
    deletePassageSummaryCache(this.deps.summaryOps, passageId, this.deps.readOnly);
  }
}
