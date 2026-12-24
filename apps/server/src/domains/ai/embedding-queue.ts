import type { PassageSearchDegradedReason } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageEmbeddingUpsert, VectorsSqliteEngine } from "../../core/vectors-sqlite-ops.js";
import {
  type VectorRecallProvider,
  type VectorRecallResult,
  slicePassageContent,
} from "../passages/index.js";
import { EmbeddingClientError, callEmbeddings } from "./embedding-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";

const DEFAULT_BATCH_SIZE = 16;

/**
 * 按库运行态隔离的原段向量化增量队列与召回提供者（v3.8 W2，ADR-124 / ADR-127）：
 * - 绑定单一 `LibraryRuntime` 的 `VectorsSqliteEngine`；切库 `dispose()` 后立即拒收任何晚到写入；
 * - 单飞防重入；PII 送模前经 `PiiGuard` 脱敏/拦截（`skip` fail-closed）；
 * - 向量召回端点未配置或故障时显式返回 `degraded_reason`，绝不静默吞错或阻断 FTS。
 */
export class EmbeddingQueueService {
  private _disposed = false;
  private _inFlight: Promise<number> | null = null;
  private _pendingDocIds: Set<string> | "all" | null = null;

  constructor(
    private readonly vectors: VectorsSqliteEngine,
    private readonly store: ReadModelStore,
    private readonly localSecurity: LocalSecurityManager,
    private readonly piiGuard: PiiGuard,
  ) {}

  dispose(): void {
    this._disposed = true;
    this.vectors.close();
  }

  isDisposed(): boolean {
    return this._disposed || this.vectors.isClosed();
  }

  deleteForDocuments(documentIds: readonly string[]): number {
    if (this.isDisposed()) return 0;
    return this.vectors.deleteByDocumentIds(documentIds);
  }

  pruneToActiveDocuments(): number {
    if (this.isDisposed()) return 0;
    const ignorePaths = this.store.getOntology().ignore_paths;
    const activeIds = new Set<string>();
    for (const [docId, doc] of this.store.documentsById.entries()) {
      if (
        !doc.document.excluded_by_blacklist &&
        doc.document.mount_status === "mounted" &&
        !isBlacklistedRelPath(doc.document.relative_path, ignorePaths)
      ) {
        activeIds.add(docId);
      }
    }
    return this.vectors.pruneAbsentDocuments(activeIds);
  }

  private mergePendingScope(documentIds?: readonly string[]): void {
    if (!documentIds) {
      this._pendingDocIds = "all";
      return;
    }
    if (this._pendingDocIds === "all") return;
    if (!this._pendingDocIds) {
      this._pendingDocIds = new Set(documentIds);
      return;
    }
    for (const id of documentIds) {
      this._pendingDocIds.add(id);
    }
  }

  /**
   * 同步缺失或 `passage_hash` 已变化的原段向量（单飞合并并发触发）。
   * 返回本次实际写入的向量条数。
   */
  async syncIncremental(documentIds?: readonly string[]): Promise<number> {
    if (this.isDisposed()) return 0;
    this.mergePendingScope(documentIds);
    if (this._inFlight) {
      return this._inFlight;
    }
    const run = (async () => {
      let totalWritten = 0;
      while (this._pendingDocIds !== null && !this.isDisposed()) {
        const nextScope = this._pendingDocIds;
        this._pendingDocIds = null;
        totalWritten += await this.runOnce(nextScope === "all" ? undefined : [...nextScope]);
      }
      return totalWritten;
    })();
    this._inFlight = run;
    try {
      return await run;
    } finally {
      if (this._inFlight === run) {
        this._inFlight = null;
      }
    }
  }

  private async runOnce(documentIds?: readonly string[]): Promise<number> {
    if (this.isDisposed()) return 0;
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return 0;

    this.pruneToActiveDocuments();

    const { slot, apiKey } = resolveEffectiveModelConfig(
      "embedding",
      this.localSecurity.getAiModelsConfig(),
    );
    if (!slot.enabled) return 0;

    const ontology = this.store.getOntology();
    const ignorePaths = ontology.ignore_paths;
    const egress = classifyEgress(slot.base_url);
    const policyFacts = {
      access_policy: ontology.access_policy ?? {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      ignore_path_prefixes: ignorePaths.map((entry) => entry.path_prefix),
    };

    const targetDocSet = documentIds ? new Set(documentIds) : null;
    const activePassageIds = new Set<string>();
    const candidates: Array<{
      passageId: string;
      documentId: string;
      contentHash: string;
      passageHash: string;
      text: string;
    }> = [];

    for (const row of passagesEngine.iterateAll()) {
      const doc = this.store.documentsById.get(row.document_id);
      if (
        !doc ||
        doc.document.excluded_by_blacklist ||
        doc.document.mount_status !== "mounted" ||
        isBlacklistedRelPath(doc.document.relative_path, ignorePaths)
      ) {
        continue;
      }
      // ADR-127 / ADR-073：云端 Embedding 严格遵守 access_policy.ai_processing 白名单，本机回环直通。
      const policy = evaluatePolicy(
        { kind: "local_owner" },
        "ai.batch_compile",
        {
          kind: "document",
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
        },
        egress,
        policyFacts,
      );
      if (policy.decision !== "allow") {
        continue;
      }
      if (targetDocSet && !targetDocSet.has(row.document_id)) {
        activePassageIds.add(row.passage_id);
        continue;
      }
      const content = slicePassageContent(doc.content_markdown, row.start_line, row.end_line);
      if (!content) continue;
      const heading = row.heading_path.length > 0 ? `${row.heading_path.join(" / ")}\n` : "";
      const rawText = `${heading}${content}`;
      let guardedText = rawText;
      try {
        const decision = this.piiGuard.guard(rawText, slot.base_url);
        if (decision.action === "skip") continue;
        guardedText = decision.text;
      } catch {
        // fail-closed: PII guard failure skips sending
        continue;
      }
      activePassageIds.add(row.passage_id);
      candidates.push({
        passageId: row.passage_id,
        documentId: row.document_id,
        contentHash: doc.document.content_hash,
        passageHash: row.passage_hash,
        text: guardedText,
      });
    }

    if (!targetDocSet) {
      this.vectors.pruneToPassageIds(activePassageIds, slot.model);
    }

    const missingIds = this.vectors.filterStaleOrMissing(candidates, slot.model);
    const pending = candidates.filter((c) => missingIds.has(c.passageId));
    if (pending.length === 0) return 0;

    let written = 0;
    for (let offset = 0; offset < pending.length; offset += DEFAULT_BATCH_SIZE) {
      if (this.isDisposed()) break;
      const batch = pending.slice(offset, offset + DEFAULT_BATCH_SIZE);
      const result = await callEmbeddings({
        slot,
        apiKey,
        inputs: batch.map((b) => b.text),
        quietErrors: true,
      });
      // 切库保护：异步等待返回后若当前运行态已关闭，绝不写入旧库或串库
      if (this.isDisposed()) break;
      const upserts: PassageEmbeddingUpsert[] = batch.map((item, idx) => ({
        passageId: item.passageId,
        documentId: item.documentId,
        contentHash: item.contentHash,
        passageHash: item.passageHash,
        modelId: result.model,
        vector: result.vectors[idx]!,
      }));
      written += this.vectors.upsertEmbeddings(upserts);
    }
    return written;
  }

  createVectorRecallProvider(): VectorRecallProvider {
    return {
      recall: async (query: string, limit: number): Promise<VectorRecallResult> => {
        if (this.isDisposed()) {
          return { hits: [], degraded_reason: "embedding_not_configured" };
        }
        const { slot, apiKey } = resolveEffectiveModelConfig(
          "embedding",
          this.localSecurity.getAiModelsConfig(),
        );
        if (!slot.enabled) {
          return { hits: [], degraded_reason: "embedding_not_configured" };
        }
        let guardedQuery = query;
        try {
          const decision = this.piiGuard.guard(query, slot.base_url);
          if (decision.action === "skip") {
            return { hits: [], degraded_reason: "embedding_pii_blocked" };
          }
          guardedQuery = decision.text;
        } catch {
          return { hits: [], degraded_reason: "embedding_pii_blocked" };
        }

        try {
          const result = await callEmbeddings({
            slot,
            apiKey,
            inputs: [guardedQuery],
            quietErrors: true,
          });
          if (this.isDisposed()) {
            return { hits: [], degraded_reason: "embedding_not_configured" };
          }
          const queryVec = result.vectors[0];
          if (!queryVec) {
            return { hits: [], degraded_reason: "embedding_endpoint_error" };
          }
          return {
            hits: this.vectors.searchTopK(queryVec, slot.model, limit),
          };
        } catch (error) {
          const degraded: PassageSearchDegradedReason =
            error instanceof EmbeddingClientError
              ? error.degradedReason
              : "embedding_endpoint_error";
          return { hits: [], degraded_reason: degraded };
        }
      },
    };
  }
}
