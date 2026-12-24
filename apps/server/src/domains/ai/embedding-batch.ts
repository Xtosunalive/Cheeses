import type { AiModelSlot } from "@cheeses/shared";
import { logger } from "../../core/logger.js";
import type { PassageEmbeddingUpsert, VectorsSqliteEngine } from "../../core/vectors-sqlite-ops.js";
import { EmbeddingClientError, callEmbeddings } from "./embedding-client.js";

export interface IsolatedEmbeddingPassage {
  readonly passageId: string;
  readonly documentId: string;
  readonly reason: string;
}

export interface EmbeddingSyncStats {
  readonly written: number;
  readonly failedCount: number;
  readonly isolatedPassages: readonly IsolatedEmbeddingPassage[];
  readonly lastError: string | null;
}

export interface EmbeddingCandidate {
  readonly passageId: string;
  readonly documentId: string;
  readonly contentHash: string;
  readonly passageHash: string;
  readonly text: string;
}

const INPUT_REJECTION_STATUSES = new Set([400, 413, 422]);

/** 仅客户端输入拒收（400/413/422）才值得退化逐条隔离；5xx/超时/断网属端点整体故障，必须立刻中止本轮。 */
function isPerInputRejection(err: unknown): boolean {
  return (
    err instanceof EmbeddingClientError &&
    err.upstreamStatus !== undefined &&
    INPUT_REJECTION_STATUSES.has(err.upstreamStatus)
  );
}

/**
 * 向量化批次写入与单段故障隔离（v3.8 W2）：
 * - 端点整体故障（5xx/超时/不可达）立即中止本轮，绝不放大调用；
 * - 仅批内输入拒收（400/413/422）退化逐条，并将坏段持久化写入 `vectors.sqlite` 隔离表。
 */
export async function upsertBatchWithIsolation(params: {
  readonly batch: readonly EmbeddingCandidate[];
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly vectors: VectorsSqliteEngine;
  readonly isDisposed: () => boolean;
  readonly isolatedPassages: IsolatedEmbeddingPassage[];
}): Promise<{
  readonly written: number;
  readonly abortRound: boolean;
  readonly roundError: string | null;
}> {
  const { batch, slot, apiKey, vectors, isDisposed, isolatedPassages } = params;
  try {
    const result = await callEmbeddings({
      slot,
      apiKey,
      inputs: batch.map((b) => b.text),
      quietErrors: true,
    });
    if (isDisposed()) return { written: 0, abortRound: true, roundError: null };
    const upserts: PassageEmbeddingUpsert[] = batch.map((item, idx) => ({
      passageId: item.passageId,
      documentId: item.documentId,
      contentHash: item.contentHash,
      passageHash: item.passageHash,
      modelId: result.model,
      vector: result.vectors[idx]!,
    }));
    return { written: vectors.upsertEmbeddings(upserts), abortRound: false, roundError: null };
  } catch (batchErr) {
    if (isDisposed()) return { written: 0, abortRound: true, roundError: null };
    const batchReason = batchErr instanceof Error ? batchErr.message : String(batchErr);
    if (!isPerInputRejection(batchErr)) {
      logger.warn(
        { batch_size: batch.length, err: batchReason },
        "Embedding endpoint error; aborting background sync round",
      );
      return { written: 0, abortRound: true, roundError: batchReason };
    }
    logger.warn(
      { batch_size: batch.length, err: batchReason },
      "Embedding batch rejected input; falling back to per-passage isolation",
    );
    let written = 0;
    for (const item of batch) {
      if (isDisposed()) break;
      try {
        const single = await callEmbeddings({
          slot,
          apiKey,
          inputs: [item.text],
          quietErrors: true,
        });
        if (isDisposed()) break;
        const vec = single.vectors[0];
        if (!vec) {
          throw new Error("Empty embedding vector returned");
        }
        written += vectors.upsertEmbeddings([
          {
            passageId: item.passageId,
            documentId: item.documentId,
            contentHash: item.contentHash,
            passageHash: item.passageHash,
            modelId: single.model,
            vector: vec,
          },
        ]);
      } catch (itemErr) {
        const reason = itemErr instanceof Error ? itemErr.message : String(itemErr);
        if (!isPerInputRejection(itemErr)) {
          logger.warn(
            { passage_id: item.passageId, err: reason },
            "Embedding endpoint failed during per-passage isolation; aborting round",
          );
          return { written, abortRound: true, roundError: reason };
        }
        vectors.upsertIsolatedPassage({
          passageId: item.passageId,
          documentId: item.documentId,
          passageHash: item.passageHash,
          modelId: slot.model,
          reason,
        });
        isolatedPassages.push({
          passageId: item.passageId,
          documentId: item.documentId,
          reason,
        });
        logger.warn(
          { passage_id: item.passageId, document_id: item.documentId, err: reason },
          "Embedding passage persisted to isolation table after failure",
        );
      }
    }
    return { written, abortRound: false, roundError: null };
  }
}
