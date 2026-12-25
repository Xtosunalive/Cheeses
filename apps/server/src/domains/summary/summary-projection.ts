import {
  type AuthContext,
  type ContextLayerCitation,
  type ContextLayerDetailLevel,
  type ContextLayerGap,
  type ContextLayerSummary,
  ContextLayerSummarySchema,
  type IgnorePathEntry,
  LOCAL_OWNER_AUTH_CONTEXT,
  isUserAuth,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { computePiiPolicyHash } from "../ai/index.js";
import type { EvidenceKnowledgePackService } from "../documents/index.js";
import type { SummaryConsentService } from "./summary-consent.js";
import {
  SUMMARY_PROMPT_VERSION,
  buildEmptyContextLayerSummary,
  deriveContextLayerStatus,
  filterAuthorizedMcpGaps,
  isSummaryCacheFresh,
  mapPackToControlledGaps,
  parseFactsJson,
  verifyLineRangeGroundTruth,
} from "./summary-pure.js";
import type { SummaryQueueService } from "./summary-queue.js";

export interface SummaryProjectionDeps {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly consentService: SummaryConsentService;
  readonly queueService?: Pick<SummaryQueueService, "isPassageGenerating">;
  readonly evidencePack: EvidenceKnowledgePackService;
  readonly libraryRealDir: string;
  readonly readOnly?: boolean;
}

function extractControlledGaps(
  evidencePack: EvidenceKnowledgePackService,
  auth: AuthContext,
  documentId: string,
  startLine: number,
  endLine: number,
): ContextLayerGap[] {
  if (!isUserAuth(auth)) return [];
  try {
    return mapPackToControlledGaps(evidencePack.getPack(auth, documentId, { startLine, endLine }));
  } catch {
    return [];
  }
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
    const isReady = summaryStatus === "ready" && cached !== null;
    const l1Gaps =
      isReady && detailLevel !== "l0"
        ? extractControlledGaps(
            this.deps.evidencePack,
            auth,
            citation.document_id,
            citation.start_line,
            citation.end_line,
          )
        : [];
    return this.buildSummaryPayload({
      passageId,
      citation,
      source,
      cached,
      status: summaryStatus,
      modelId,
      detailLevel,
      l1Gaps,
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
      l1Gaps: [],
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

    const { citation, source, cached, summaryStatus, modelId, ignorePaths } = resolved;
    const isReady = summaryStatus === "ready" && cached !== null;
    const l1Gaps =
      isReady && detailLevel !== "l0"
        ? filterAuthorizedMcpGaps(
            extractControlledGaps(
              this.deps.evidencePack,
              LOCAL_OWNER_AUTH_CONTEXT,
              citation.document_id,
              citation.start_line,
              citation.end_line,
            ),
            (docId) => this.isMcpDocVisible(docId, ignorePaths, isDocAllowed),
          )
        : [];
    return this.buildSummaryPayload({
      passageId,
      citation,
      source,
      cached,
      status: summaryStatus,
      modelId,
      detailLevel,
      l1Gaps,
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
    } = this.evaluateSummaryState(passageId, runtimeDoc, citation, source.contentHash);
    return { status: "ok" as const, citation, source, cached, summaryStatus, modelId, ignorePaths };
  }

  private isMcpDocVisible(
    docId: string,
    ignorePaths: readonly IgnorePathEntry[],
    isDocAllowed: (relativePath: string, docId: string) => boolean,
  ): boolean {
    const doc = this.deps.store.getDocumentById(docId);
    if (!doc) return false;
    const d = doc.document;
    if (d.mount_status !== "mounted" || d.excluded_by_blacklist) return false;
    if (isBlacklistedRelPath(d.relative_path, ignorePaths)) return false;
    if (d.author_user_id) return false;
    return isDocAllowed(d.relative_path, d.id);
  }

  private buildSummaryPayload(params: {
    readonly passageId: string;
    readonly citation: ContextLayerCitation;
    readonly source: { readonly contentHash: string; readonly excerpt: string };
    readonly cached: ReturnType<VectorsSummaryOps["getSummary"]>;
    readonly status: ContextLayerSummary["status"];
    readonly modelId: string;
    readonly detailLevel: ContextLayerDetailLevel;
    readonly l1Gaps: readonly ContextLayerGap[];
  }): ContextLayerSummary {
    const { passageId, citation, source, cached, status, modelId, detailLevel, l1Gaps } = params;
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
      l1_gaps: l1Gaps,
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
    runtimeDoc: NonNullable<ReturnType<ReadModelStore["getDocumentById"]>>,
    citation: ContextLayerCitation,
    contentHash: string,
  ) {
    const modelId = this.deps.consentService.resolveModel().slot.model;
    const promptVer = SUMMARY_PROMPT_VERSION;
    const authAllowed = this.deps.consentService.isDocumentAuthorized(runtimeDoc).allowed;

    const piiPolicyHash = computePiiPolicyHash(this.deps.localSecurity.getPiiConfig());
    const cached =
      authAllowed && modelId && this.deps.summaryOps && !this.deps.summaryOps.isClosed()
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
      isGenerating: this.deps.queueService?.isPassageGenerating(passageId) ?? false,
      summaryEnabled: authAllowed,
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
