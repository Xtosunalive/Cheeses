import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../core/vectors-summary-ops.js";
import { SummaryProjectionService } from "../domains/summary/index.js";

/**
 * 按库装配 L0/L1/L2 只读分层摘要投影服务（v3.10 W1 / ≤ 30 行）。
 */
export function createSummaryServices(deps: {
  readonly libraryRealDir: string;
  readonly vectors: VectorsSqliteEngine;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
}) {
  const summaryOps = new VectorsSummaryOps(deps.vectors);
  const summaryProjection = new SummaryProjectionService({
    summaryOps,
    store: deps.store,
    localSecurity: deps.localSecurity,
    libraryRealDir: deps.libraryRealDir,
  });

  return {
    summaryOps,
    summaryProjection,
  };
}
