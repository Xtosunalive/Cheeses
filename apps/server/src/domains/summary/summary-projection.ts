import {
  type AuthContext,
  type ContextLayerCitation,
  type ContextLayerDetailLevel,
  type ContextLayerGap,
  type ContextLayerSummary,
  ContextLayerSummarySchema,
  type KnowledgePack,
  isUserAuth,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { computePiiPolicyHash } from "../ai/index.js";
import type { EvidenceKnowledgePackService } from "../documents/index.js";
import type { SummaryConsentService } from "./summary-consent.js";
import {
  SUMMARY_PROMPT_VERSION,
  deriveContextLayerStatus,
  isSummaryCacheFresh,
  verifyLineRangeGroundTruth,
} from "./summary-pure.js";
import type { SummaryQueueService } from "./summary-queue.js";

export interface SummaryProjectionDeps {
  readonly summaryOps: VectorsSummaryOps;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly consentService: SummaryConsentService;
  readonly queueService: SummaryQueueService;
  readonly evidencePack: EvidenceKnowledgePackService;
  readonly libraryRealDir: string;
}

function parseFactsJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
  } catch {
    return [];
  }
}

function extractControlledGaps(
  evidencePack: EvidenceKnowledgePackService,
  auth: AuthContext,
  documentId: string,
  startLine: number,
  endLine: number,
): ContextLayerGap[] {
  if (!isUserAuth(auth)) return [];
  let pack: KnowledgePack;
  try {
    pack = evidencePack.getPack(auth, documentId, { startLine, endLine });
  } catch {
    return [];
  }

  const gaps: ContextLayerGap[] = [];
  const citationsByGroup = new Map<string, ContextLayerCitation[]>();
  for (const group of pack.groups) {
    const citations = group.members.map((m) => ({
      document_id: m.document_id,
      relative_path: m.relative_path,
      start_line: m.start_line,
      end_line: m.end_line,
      passage_hash: m.range_hash,
    }));
    citationsByGroup.set(group.group_id, citations);
    if (group.status === "stale" || group.status === "needs_review") {
      gaps.push({
        kind: group.status,
        summary: group.status_reason || `证据组「${group.topic}」状态：${group.status}`,
        citations,
      });
    }
  }

  for (const ev of pack.events) {
    const citations = citationsByGroup.get(ev.group_id) ?? [];
    const kind: ContextLayerGap["kind"] | null =
      ev.event_type === "conflicted"
        ? "conflict"
        : ev.status === "stale"
          ? "stale"
          : ev.status === "needs_review"
            ? /order|序|missing_order/i.test(ev.status_reason)
              ? "missing_order"
              : "needs_review"
            : null;
    if (kind)
      gaps.push({
        kind,
        summary: ev.status_reason || ev.rationale || `证据事件：${kind}`,
        citations,
      });
  }
  return gaps;
}

function buildEmptySummary(
  passageId: string,
  status: "no_match" | "unauthorized",
  detailLevel: ContextLayerDetailLevel,
): ContextLayerSummary {
  return ContextLayerSummarySchema.parse({
    passage_id: passageId,
    document_id: null,
    relative_path: null,
    start_line: null,
    end_line: null,
    content_hash: null,
    passage_hash: null,
    status,
    l0: null,
    l1_facts: [],
    l1_gaps: [],
    ...(detailLevel === "l2" ? { l2_excerpt: null } : {}),
    citations: [],
    model_id: null,
    prompt_ver: null,
    updated_at: null,
    error_message: null,
    retryable: false,
  });
}

export class SummaryProjectionService {
  constructor(private readonly deps: SummaryProjectionDeps) {}

  getPassageSummary(
    passageId: string,
    auth: AuthContext,
    detailLevel: ContextLayerDetailLevel = "l1",
  ): ContextLayerSummary {
    const passage = this.deps.store.passages?.getById(passageId) ?? null;
    if (!passage) return buildEmptySummary(passageId, "no_match", detailLevel);

    const runtimeDoc = this.deps.store.getDocumentById(passage.document_id);
    if (!runtimeDoc) {
      this.delPassage(passageId);
      return buildEmptySummary(passageId, "no_match", detailLevel);
    }

    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    const isExcluded =
      runtimeDoc.document.mount_status !== "mounted" ||
      runtimeDoc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
    if (!isDocumentVisibleToActor(runtimeDoc, auth, ignorePaths)) {
      if (isExcluded) this.delPassage(passageId);
      return buildEmptySummary(passageId, "unauthorized", detailLevel);
    }

    const expectedContentHash =
      runtimeDoc.document.content_hash ?? runtimeDoc.document.acknowledged_hash;
    const source = this.loadAndVerifyPassage(
      runtimeDoc.document.relative_path,
      passage.start_line,
      passage.end_line,
      expectedContentHash,
    );
    if (!source) {
      this.delPassage(passageId);
      return buildEmptySummary(passageId, "no_match", detailLevel);
    }

    const citation: ContextLayerCitation = {
      document_id: runtimeDoc.document.id,
      relative_path: runtimeDoc.document.relative_path,
      start_line: passage.start_line,
      end_line: passage.end_line,
      passage_hash: passage.passage_hash,
    };
    const { cached, status, modelId } = this.evaluateSummaryState(
      passageId,
      runtimeDoc,
      citation,
      source.contentHash,
    );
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
      l1_gaps:
        isReady && detailLevel !== "l0"
          ? extractControlledGaps(
              this.deps.evidencePack,
              auth,
              citation.document_id,
              citation.start_line,
              citation.end_line,
            )
          : [],
      ...(detailLevel === "l2" ? { l2_excerpt: source.excerpt } : {}),
      citations: [citation],
      model_id: cached?.model_id ?? (modelId || null),
      prompt_ver: cached?.prompt_ver ?? SUMMARY_PROMPT_VERSION,
      updated_at: isReady || isFailed ? (cached?.updated_at ?? null) : null,
      error_message: isFailed ? (cached?.error_message ?? "summary_generation_failed") : null,
      retryable: isFailed,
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
    if (!authAllowed) this.delPassage(passageId, true);

    const piiPolicyHash = computePiiPolicyHash(this.deps.localSecurity.getPiiConfig());
    const cached =
      authAllowed && modelId && !this.deps.summaryOps.isClosed()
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
      isGenerating: this.deps.queueService.isPassageGenerating(passageId),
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

  private delPassage(passageId: string, onlyIfPresent = false): void {
    if (this.deps.summaryOps.isClosed()) return;
    if (onlyIfPresent && !this.deps.summaryOps.getLatestSummaryForPassage(passageId)) return;
    this.deps.summaryOps.deleteByPassageIds([passageId]);
  }
}
