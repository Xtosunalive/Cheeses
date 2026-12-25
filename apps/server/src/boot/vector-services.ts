import type { LocalSecurityManager } from "../core/local-security.js";
import { logger } from "../core/logger.js";
import type { ReadModelStore } from "../core/read-model.js";
import { VectorsSqliteEngine } from "../core/vectors-sqlite-ops.js";
import { EmbeddingQueueService } from "../domains/ai/embedding-queue.js";
import type { AiService } from "../domains/ai/index.js";
import type { DocumentService } from "../domains/documents/index.js";

/**
 * 按库装配独立向量存储与增量队列（v3.8 W2，自 `library-read-services.ts` 拆出守 200 行红线）。
 */
export function createVectorServices(deps: {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly ai: AiService;
  readonly documents: DocumentService;
}) {
  const vectors = VectorsSqliteEngine.open(deps.libraryRealDir);
  const embeddingQueue = new EmbeddingQueueService(
    vectors,
    deps.store,
    deps.localSecurity,
    deps.ai.piiGuard,
  );
  const triggerIncrementalSync = () => {
    void embeddingQueue.syncIncremental().catch((err) => {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "Background vector embedding sync failed",
      );
    });
  };
  deps.ai.setEmbeddingStatusReader?.(() => embeddingQueue.getStatusSummary());
  deps.ai.setOnEmbeddingSyncRequested?.(triggerIncrementalSync);
  deps.documents.addAfterScanCallback({
    name: "vector-embeddings",
    run: () => {
      embeddingQueue.pruneToActiveDocuments();
      triggerIncrementalSync();
    },
  });
  return {
    vectors,
    embeddingQueue,
    vectorRecallProvider: embeddingQueue.createVectorRecallProvider(),
  };
}
