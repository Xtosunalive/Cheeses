import {
  type AuthContext,
  type ContextLayerCitation,
  type ContextLayerDetailLevel,
  type ContextLayerSummary,
  ContextLayerSummarySchema,
  type IgnorePathEntry,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { computePiiPolicyHash, resolveEffectiveModelConfig } from "../ai/index.js";
import {
  SUMMARY_PROMPT_VERSION,
  buildEmptyContextLayerSummary,
  deriveContextLayerStatus,
  isSummaryCacheFresh,
  parseFactsJson,
  verifyLineRangeGroundTruth,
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
    const passage = this.deps.store.passages?.getById(passageId) ?? null;
    if (!passage) return { status: "no_match" as const };

    const runtimeDoc = this.deps.store.getDocumentById(passage.document_id);
    if (!runtimeDoc) {
      this.delPassage(passageId);
      return { status: "no_match" as const };
    }

    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    const isExcluded =
      runtimeDoc.document.mount_status !== "mounted" ||
      runtimeDoc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
    if (isExcluded || !isVisible(runtimeDoc, ignorePaths)) {
      if (isExcluded) this.delPassage(passageId);
      return { status: "no_match" as const };
    }

    const expectedHash = runtimeDoc.document.content_hash ?? runtimeDoc.document.acknowledged_hash;
    const source = this.loadAndVerifyPassage(
      runtimeDoc.document.relative_path,
      passage.start_line,
      passage.end_line,
      expectedHash,
    );
    if (!source) {
      this.delPassage(passageId);
      return { status: "no_match" as const };
    }

    const citation: ContextLayerCitation = {
      document_id: runtimeDoc.document.id,
      relative_path: runtimeDoc.document.relative_path,
      start_line: passage.start_line,
      end_line: passage.end_line,
      passage_hash: passage.passage_hash,
    };
    const {
      cached,
      status: summaryStatus,
      modelId,
    } = this.evaluateSummaryState(passageId, citation, source.contentHash);
    return { status: "ok" as const, citation, source, cached, summaryStatus, modelId, ignorePaths };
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
    return ContextLayerSummarySchema.parse({
      passage_id: passageId,
      document_id: citation.document_id,
      relative_path: citation.relative_path,
      start_line: citation.start_line,
      end_line: citation.end_line,
      content_hash: source.contentHash,
      passage_hash: citation.passage_hash,
      status,
      l0: isReady ? cached.l0_text : null,
      l1_facts: isReady && detailLevel !== "l0" ? parseFactsJson(cached.l1_facts_json) : [],
      ...(detailLevel === "l2" ? { l2_excerpt: source.excerpt } : {}),
      citations: [citation],
      model_id: cached?.model_id ?? (modelId || null),
      prompt_ver: cached?.prompt_ver ?? SUMMARY_PROMPT_VERSION,
      updated_at: isReady || isFailed ? (cached?.updated_at ?? null) : null,
      error_message: isFailed ? (cached?.error_message ?? "summary_generation_failed") : null,
      retryable: isFailed && cached?.error_message !== "pii_blocked",
    });
  }

  private evaluateSummaryState(
    passageId: string,
    citation: ContextLayerCitation,
    contentHash: string,
  ) {
    const modelId = resolveEffectiveModelConfig(
      "summary",
      this.deps.localSecurity.getAiModelsConfig(),
    ).slot.model;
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

  private loadAndVerifyPassage(
    relativePath: string,
    startLine: number,
    endLine: number,
    expectedContentHash: string,
  ): { readonly contentHash: string; readonly lineHash: string; readonly excerpt: string } | null {
    try {
      const current = loadCurrentSource(this.deps.libraryRealDir, relativePath);
      if (current.hash !== expectedContentHash) return null;
      const truth = verifyLineRangeGroundTruth(current.raw, startLine, endLine);
      if (!truth.ok) return null;
      current.assertUnchanged();
      return { contentHash: current.hash, lineHash: truth.lineHash, excerpt: truth.excerpt };
    } catch {
      return null;
    }
  }

  private delPassage(passageId: string): void {
    if (this.deps.readOnly || !this.deps.summaryOps || this.deps.summaryOps.isClosed()) return;
    this.deps.summaryOps.deleteByPassageIds([passageId]);
  }
}
