import fs from "node:fs";
import type { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../core/vectors-summary-ops.js";
import {
  EmbeddingQueueService,
  PiiGuard,
  resolveEffectiveModelConfig,
} from "../domains/ai/index.js";
import { PassageRetrievalService, type VectorRecallProvider } from "../domains/passages/index.js";
import { SummaryProjectionService } from "../domains/summary/index.js";
import { getVaultRuntimePaths } from "./sandbox.js";

function statStamp(absPath: string): string {
  try {
    const st = fs.statSync(absPath, { bigint: true });
    return `${st.mtimeNs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function createMissingVectorsProvider(localSecurity: LocalSecurityManager): VectorRecallProvider {
  return {
    recall: async () => {
      const { slot } = resolveEffectiveModelConfig("embedding", localSecurity.getAiModelsConfig());
      return {
        hits: [],
        degraded_reason: slot.enabled ? "embedding_not_enabled" : "embedding_not_configured",
      };
    },
  };
}

export interface StdioPassageServices {
  readonly passageRetrieval: PassageRetrievalService;
  readonly summaryProjection: SummaryProjectionService;
}

/**
 * 为 MCP stdio 入口装配纯只读原段检索与 L0/L1/L2 分层摘要投影服务：
 * - `.cheeses/vectors.sqlite` 仅经 `openReadOnly` 打开（不存在返回 `null`，不在原目录建库或修改原件）；
 * - `SummaryProjectionService` 统一只读投影，零静默写盘。
 */
export function createMcpStdioPassageManager(deps: {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly localSecurity: LocalSecurityManager;
  readonly libraryId?: string;
}) {
  const { libraryRealDir, store } = deps;
  const { vectorsSqlitePath } = getVaultRuntimePaths(libraryRealDir);
  const vectorsStamp = () =>
    `${statStamp(vectorsSqlitePath)}|${statStamp(`${vectorsSqlitePath}-wal`)}`;
  const libraryId = deps.libraryId ?? "default";
  let vectors: VectorsSqliteEngine | null = null;
  let lastVectorsStamp = "";

  const build = (localSecurity: LocalSecurityManager): StdioPassageServices => {
    vectors?.close();
    // 快照读取过程中若有新写入，下一次调用仍须刷新。
    lastVectorsStamp = vectorsStamp();
    vectors = VectorsSqliteEngine.openReadOnly(libraryRealDir);
    const piiGuard = new PiiGuard(localSecurity);
    const vectorRecallProvider = vectors
      ? new EmbeddingQueueService(
          vectors,
          store,
          localSecurity,
          piiGuard,
        ).createVectorRecallProvider()
      : createMissingVectorsProvider(localSecurity);
    const summaryProjection = new SummaryProjectionService({
      summaryOps: vectors ? new VectorsSummaryOps(vectors, { readOnly: true }) : null,
      store,
      localSecurity,
      libraryRealDir,
    });
    return {
      passageRetrieval: new PassageRetrievalService(store, () => libraryId, vectorRecallProvider),
      summaryProjection,
    };
  };

  let services = build(deps.localSecurity);
  return {
    get current(): StdioPassageServices {
      return services;
    },
    refreshIfNeeded(localSecurity: LocalSecurityManager, forceRebuild = false) {
      const nextVectorsStamp = vectorsStamp();
      if (!forceRebuild && nextVectorsStamp === lastVectorsStamp) return null;
      services = build(localSecurity);
      return services;
    },
  };
}
