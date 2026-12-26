import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../core/vectors-summary-ops.js";
import type { PiiGuard } from "../domains/ai/index.js";
import { SummaryOnDemandService, SummaryProjectionService } from "../domains/summary/index.js";

/**
 * 按库装配 L0/L1/L2 分层摘要投影与按需即时 AI 生成服务（v3.10 W1/W3 / ≤ 40 行）。
 */
export function createSummaryServices(deps: {
  readonly libraryRealDir: string;
  readonly vectors: VectorsSqliteEngine;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly piiGuard: PiiGuard;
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

  return {
    summaryOps,
    summaryProjection,
    summaryOnDemand,
  };
}
