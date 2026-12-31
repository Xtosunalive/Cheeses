import type {
  AuthContext,
  ContextLayerCitation,
  ContextLayerDetailLevel,
  ContextLayerSummary,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { resolveEffectiveModelConfig } from "../ai/index.js";
import {
  type VerifiedPassageSource,
  resolveVerifiedPassageContext,
} from "./summary-ground-truth.js";
import { isChatSlotReadyForOnDemand, summaryPolicyHash } from "./summary-ondemand-pure.js";
import {
  buildContextLayerSummaryPayload,
  buildEmptyContextLayerSummary,
  isSummaryCacheFresh,
  parseFactsJson,
} from "./summary-pure.js";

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

export function buildOnDemandStatusPayload(params: {
  readonly passageId: string;
  readonly citation: ContextLayerCitation;
  readonly source: VerifiedPassageSource;
  readonly status: "unauthorized" | "not_generated";
  readonly modelId: string | null;
  readonly promptVer: string;
  readonly detailLevel: ContextLayerDetailLevel;
}): ContextLayerSummary {
  return buildContextLayerSummaryPayload({
    passageId: params.passageId,
    citation: params.citation,
    contentHash: params.source.contentHash,
    excerpt: params.source.excerpt,
    status: params.status,
    l0: null,
    l1Facts: [],
    modelId: params.modelId,
    promptVer: params.promptVer,
    updatedAt: null,
    errorMessage: null,
    retryable: false,
    detailLevel: params.detailLevel,
  });
}

export function findFreshCachedSummaryPayload(params: {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly isWritable: boolean;
  readonly passageId: string;
  readonly citation: ContextLayerCitation;
  readonly source: VerifiedPassageSource;
  readonly modelId: string;
  readonly promptVer: string;
  readonly piiPolicyHash: string;
  readonly detailLevel: ContextLayerDetailLevel;
}): ContextLayerSummary | null {
  if (!params.isWritable || !params.summaryOps || !params.modelId) return null;
  const cached = params.summaryOps.getSummary(params.passageId, params.modelId, params.promptVer);
  if (
    !cached ||
    !isSummaryCacheFresh(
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
        contentHash: params.source.contentHash,
        passageHash: params.citation.passage_hash,
        startLine: params.citation.start_line,
        endLine: params.citation.end_line,
        modelId: params.modelId,
        promptVer: params.promptVer,
        piiPolicyHash: params.piiPolicyHash,
      },
    )
  ) {
    return null;
  }
  return buildContextLayerSummaryPayload({
    passageId: params.passageId,
    citation: params.citation,
    contentHash: params.source.contentHash,
    excerpt: params.source.excerpt,
    status: "ready",
    l0: cached.l0_text,
    l1Facts: parseFactsJson(cached.l1_facts_json),
    modelId: cached.model_id,
    promptVer: cached.prompt_ver,
    updatedAt: cached.updated_at,
    errorMessage: null,
    retryable: false,
    detailLevel: params.detailLevel,
  });
}

/**
 * 并发单飞返回前对每位调用方独立执行只读重验：读权、挂载/排除边界、磁盘真身、
 * chat 模型可用性及生成身份（content_hash / passage_hash / model / piiPolicyHash）。
 */
export function verifyAndProjectAfterFlight(params: {
  readonly disposed: boolean;
  readonly isWritable: boolean;
  readonly store: ReadModelStore;
  readonly summaryOps: VectorsSummaryOps | null;
  readonly localSecurity: LocalSecurityManager;
  readonly libraryRealDir: string;
  readonly passageId: string;
  readonly noMatchPassageId: string;
  readonly auth: AuthContext;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly initialCitation: ContextLayerCitation;
  readonly initialContentHash: string;
  readonly initialModelId: string;
  readonly promptVer: string;
  readonly initialPiiPolicyHash: string;
  readonly result: ContextLayerSummary;
}): ContextLayerSummary {
  if (params.disposed) {
    return buildEmptyContextLayerSummary(params.noMatchPassageId, "no_match", params.detailLevel);
  }
  const postVerified = resolveVerifiedPassageContext({
    passageId: params.passageId,
    store: params.store,
    summaryOps: params.summaryOps,
    libraryRealDir: params.libraryRealDir,
    readOnly: true,
    isVisible: (doc, ignorePaths) => isDocumentVisibleToActor(doc, params.auth, ignorePaths),
  });
  if (postVerified.status !== "ok") {
    return buildEmptyContextLayerSummary(params.noMatchPassageId, "no_match", params.detailLevel);
  }

  const { slot: currentSlot } = resolveEffectiveModelConfig(
    "chat",
    params.localSecurity.getAiModelsConfig(),
  );
  if (!isChatSlotReadyForOnDemand(currentSlot)) {
    return buildOnDemandStatusPayload({
      passageId: params.passageId,
      citation: postVerified.citation,
      source: postVerified.source,
      status: "unauthorized",
      modelId: currentSlot.model || null,
      promptVer: params.promptVer,
      detailLevel: params.detailLevel,
    });
  }

  const currentPiiPolicyHash = summaryPolicyHash(
    params.localSecurity.getPiiConfig(),
    currentSlot.base_url,
  );
  const identityMatches =
    postVerified.source.contentHash === params.initialContentHash &&
    postVerified.citation.passage_hash === params.initialCitation.passage_hash &&
    postVerified.citation.start_line === params.initialCitation.start_line &&
    postVerified.citation.end_line === params.initialCitation.end_line &&
    currentSlot.model === params.initialModelId &&
    currentPiiPolicyHash === params.initialPiiPolicyHash;

  if (!identityMatches) {
    const freshNew = findFreshCachedSummaryPayload({
      summaryOps: params.summaryOps,
      isWritable: params.isWritable,
      passageId: params.passageId,
      citation: postVerified.citation,
      source: postVerified.source,
      modelId: currentSlot.model,
      promptVer: params.promptVer,
      piiPolicyHash: currentPiiPolicyHash,
      detailLevel: params.detailLevel,
    });
    return (
      freshNew ??
      buildOnDemandStatusPayload({
        passageId: params.passageId,
        citation: postVerified.citation,
        source: postVerified.source,
        status: "not_generated",
        modelId: currentSlot.model || null,
        promptVer: params.promptVer,
        detailLevel: params.detailLevel,
      })
    );
  }

  return projectDetailLevel(
    params.result,
    params.detailLevel,
    postVerified.source.excerpt,
    params.noMatchPassageId,
  );
}
