import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../core/vectors-summary-ops.js";
import type { AiService, PiiGuard } from "../domains/ai/index.js";
import { resolveEffectiveModelConfig } from "../domains/ai/model-config.js";
import { SummaryOnDemandService, SummaryProjectionService } from "../domains/summary/index.js";
import { summaryPolicyHash } from "../domains/summary/summary-ondemand-pure.js";
import { SUMMARY_PROMPT_VERSION } from "../domains/summary/summary-pure.js";

/**
 * 按库装配 L0/L1/L2 分层摘要投影与按需即时 AI 生成服务（v3.10 W1/W3 / ≤ 40 行）。
 */
export function createSummaryServices(deps: {
  readonly libraryRealDir: string;
  readonly vectors: VectorsSqliteEngine;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly piiGuard: PiiGuard;
  readonly ai: AiService;
  readonly libraryId: string;
}) {
  const summaryOps = new VectorsSummaryOps(deps.vectors);
  const summaryProjection = new SummaryProjectionService({
    summaryOps,
    store: deps.store,
    localSecurity: deps.localSecurity,
    libraryRealDir: deps.libraryRealDir,
  });
  const summaryOnDemand = new SummaryOnDemandService({
    summaryOps,
    store: deps.store,
    localSecurity: deps.localSecurity,
    piiGuard: deps.piiGuard,
    libraryRealDir: deps.libraryRealDir,
    libraryId: deps.libraryId,
  });

  deps.ai.setSummaryStatusReader?.(() => {
    const { slot } = resolveEffectiveModelConfig("chat", deps.localSecurity.getAiModelsConfig());
    const piiPolicyHash = summaryPolicyHash(deps.localSecurity.getPiiConfig(), slot.base_url);
    const activePassages = new Map(
      Array.from(deps.store.passages?.iterateAll() ?? [], (passage) => [
        passage.passage_id,
        {
          contentHash: deps.store.getDocumentById(passage.document_id)?.document.content_hash ?? "",
          passageHash: passage.passage_hash,
        },
      ]),
    );
    return {
      stale_document_count:
        slot.enabled && slot.model.trim()
          ? summaryOps.countStaleDocumentSummaries(
              slot.model,
              SUMMARY_PROMPT_VERSION,
              piiPolicyHash,
              activePassages,
            )
          : 0,
    };
  });

  return {
    summaryOps,
    summaryProjection,
    summaryOnDemand,
  };
}
