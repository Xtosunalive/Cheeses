import type { AiModelSlot } from "@cheeses/shared";
import { logger } from "../../core/logger.js";
import type { PassageEmbeddingUpsert, VectorsSqliteEngine } from "../../core/vectors-sqlite-ops.js";
import { callEmbeddings } from "./embedding-client.js";

export interface IsolatedEmbeddingPassage {
  readonly passageId: string;
  readonly documentId: string;
  readonly reason: string;
}

export interface EmbeddingSyncStats {
  readonly written: number;
  readonly failedCount: number;
  readonly isolatedPassages: readonly IsolatedEmbeddingPassage[];
}

export interface EmbeddingCandidate {
  readonly passageId: string;
  readonly documentId: string;
  readonly contentHash: string;
  readonly passageHash: string;
  readonly text: string;
}

/**
 * 向量化批次写入与单段故障隔离（v3.8 W2）：
 * - 整批失败不中止其余批次，自动退化为逐条请求；
 * - 单段失败记录 warn 并隔离，其余合法段落照常入库。
 */
export async function upsertBatchWithIsolation(params: {
  readonly batch: readonly EmbeddingCandidate[];
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly vectors: VectorsSqliteEngine;
  readonly isDisposed: () => boolean;
  readonly isolatedPassages: IsolatedEmbeddingPassage[];
}): Promise<number> {
  const { batch, slot, apiKey, vectors, isDisposed, isolatedPassages } = params;
  try {
    const result = await callEmbeddings({
      slot,
      apiKey,
      inputs: batch.map((b) => b.text),
    });
    if (isDisposed()) return 0;
    const upserts: PassageEmbeddingUpsert[] = batch.map((item, idx) => ({
      passageId: item.passageId,
      documentId: item.documentId,
      contentHash: item.contentHash,
      passageHash: item.passageHash,
      modelId: result.model,
      vector: result.vectors[idx]!,
    }));
    return vectors.upsertEmbeddings(upserts);
  } catch (batchErr) {
    if (isDisposed()) return 0;
    const batchReason = batchErr instanceof Error ? batchErr.message : String(batchErr);
    logger.warn(
      { batch_size: batch.length, err: batchReason },
      "Embedding batch failed; falling back to per-passage isolation",
    );
    let written = 0;
    for (const item of batch) {
      if (isDisposed()) break;
      try {
        const single = await callEmbeddings({
          slot,
          apiKey,
          inputs: [item.text],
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
        isolatedPassages.push({
          passageId: item.passageId,
          documentId: item.documentId,
          reason,
        });
        logger.warn(
          { passage_id: item.passageId, document_id: item.documentId, err: reason },
          "Embedding passage isolated after failure",
        );
      }
    }
    return written;
  }
}
