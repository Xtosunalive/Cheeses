import { SummaryConsentFileStore } from "../core/local-security-summary.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import { logger } from "../core/logger.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../core/vectors-summary-ops.js";
import type { AiService } from "../domains/ai/index.js";
import type { DocumentService, EvidenceKnowledgePackService } from "../domains/documents/index.js";
import {
  SummaryConsentService,
  SummaryProjectionService,
  SummaryQueueService,
} from "../domains/summary/index.js";

/**
 * 按库装配后台增量摘要许可、队列与 L0/L1/L2 投影服务（v3.8 W3 / ≤ 90 行）。
 */
export function createSummaryServices(deps: {
  readonly libraryRealDir: string;
  readonly vectors: VectorsSqliteEngine;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly ai: AiService;
  readonly documents: DocumentService;
  readonly evidencePack: EvidenceKnowledgePackService;
}) {
  const summaryOps = new VectorsSummaryOps(deps.vectors);
  const clearAllSummaries = () => {
    if (!summaryOps.isClosed()) summaryOps.deleteAllSummaries();
  };
  const summaryConsentStore =
    deps.localSecurity.summaryFiles ?? new SummaryConsentFileStore(deps.localSecurity);
  summaryConsentStore.setOnDisabled(clearAllSummaries);
  const summaryConsent = new SummaryConsentService({
    store: deps.store,
    localSecurity: deps.localSecurity,
    consentStore: summaryConsentStore,
    onInvalidated: clearAllSummaries,
  });
  const summaryQueue = new SummaryQueueService({
    summaryOps,
    store: deps.store,
    localSecurity: deps.localSecurity,
    consentService: summaryConsent,
    piiGuard: deps.ai.piiGuard,
    libraryRealDir: deps.libraryRealDir,
  });
  const summaryProjection = new SummaryProjectionService({
    summaryOps,
    store: deps.store,
    localSecurity: deps.localSecurity,
    consentService: summaryConsent,
    queueService: summaryQueue,
    evidencePack: deps.evidencePack,
    libraryRealDir: deps.libraryRealDir,
  });

  summaryQueue.reconcileOnBoot();
  deps.documents.addAfterScanCallback({
    name: "summary-layers",
    run: () => {
      try {
        summaryQueue.pruneToActiveDocuments();
        summaryQueue.triggerRun({ triggerKind: "scan" });
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "Background summary scan callback failed",
        );
      }
    },
  });

  return {
    summaryOps,
    summaryConsentStore,
    summaryConsent,
    summaryQueue,
    summaryProjection,
  };
}
