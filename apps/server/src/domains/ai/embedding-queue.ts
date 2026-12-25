import type { PassageSearchDegradedReason } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { logger } from "../../core/logger.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSqliteEngine } from "../../core/vectors-sqlite-ops.js";
import {
  type VectorRecallProvider,
  type VectorRecallResult,
  slicePassageContent,
} from "../passages/index.js";
import {
  type EmbeddingCandidate,
  type EmbeddingSyncStats,
  type IsolatedEmbeddingPassage,
  upsertBatchWithIsolation,
} from "./embedding-batch.js";
import { EmbeddingClientError, callEmbeddings } from "./embedding-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";

const DEFAULT_BATCH_SIZE = 16;
const DEFAULT_EMBEDDING_QUERY_TIMEOUT_MS = 3000;
const DEFAULT_EMBEDDING_QUERY_COOLDOWN_MS = 30_000;

function resolvePositiveMs(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 按库运行态隔离的原段向量化增量队列与召回提供者（v3.8 W2，ADR-124 / ADR-127）：
 * - 绑定单一 `LibraryRuntime` 的 `VectorsSqliteEngine`；切库 `dispose()` 后立即拒收任何晚到写入；
 * - 默认按库关闭（`embedding_index_enabled === true` 才外发）；单飞防重入；
 * - 批失败不中止整轮：自动退化逐条并隔离坏段，告警记录绝不静默吞错；
 * - 查询路径短超时（3000ms）+ 失败冷却熔断（30s），端点卡死时即时降级 FTS。
 */
export class EmbeddingQueueService {
  private _disposed = false;
  private _generation = 0;
  private _inFlight: Promise<number> | null = null;
  private _pendingDocIds: Set<string> | "all" | null = null;
  private _queryCooldownUntil = 0;
  private _queryCooldownReason: PassageSearchDegradedReason = "embedding_endpoint_unreachable";
  private _cooldownSlotKey = "";
  private _lastSyncStats: EmbeddingSyncStats = {
    written: 0,
    failedCount: 0,
    isolatedPassages: [],
    lastError: null,
  };

  constructor(
    private readonly vectors: VectorsSqliteEngine,
    private readonly store: ReadModelStore,
    private readonly localSecurity: LocalSecurityManager,
    private readonly piiGuard: PiiGuard,
    private readonly options: {
      readonly queryTimeoutMs?: number;
      readonly queryCooldownMs?: number;
    } = {},
  ) {}

  getLastSyncStats(): EmbeddingSyncStats {
    return this._lastSyncStats;
  }

  private resolveSlot() {
    return resolveEffectiveModelConfig("embedding", this.localSecurity.getAiModelsConfig());
  }

  private getQueryMs(override: number | undefined, envKey: string, fallback: number): number {
    return override ?? resolvePositiveMs(process.env[envKey], fallback);
  }

  private isDocActive(
    doc: ReturnType<ReadModelStore["documentsById"]["get"]>,
    ignorePaths: ReturnType<ReadModelStore["getOntology"]>["ignore_paths"],
  ): boolean {
    return Boolean(
      doc &&
        !doc.document.excluded_by_blacklist &&
        doc.document.mount_status === "mounted" &&
        !isBlacklistedRelPath(doc.document.relative_path, ignorePaths),
    );
  }

  getStatusSummary(): {
    readonly isolated_count: number;
    readonly last_error: string | null;
    readonly indexed_count: number;
    readonly syncing: boolean;
  } {
    if (this.isDisposed()) {
      return {
        isolated_count: 0,
        last_error: this._lastSyncStats.lastError,
        indexed_count: 0,
        syncing: false,
      };
    }
    const { slot } = this.resolveSlot();
    const modelId = slot.enabled && slot.model.trim() ? slot.model : undefined;
    return {
      isolated_count: this.vectors.countIsolatedPassages(),
      last_error: this._lastSyncStats.lastError,
      indexed_count: this.vectors.countEmbeddings(modelId),
      syncing: Boolean(this._inFlight),
    };
  }

  clearAllEmbeddings(): number {
    if (this.isDisposed() || this.vectors.isReadOnly()) return 0;
    this._generation += 1;
    this._pendingDocIds = null;
    const deleted = this.vectors.deleteAllEmbeddings();
    this._lastSyncStats = {
      ...this._lastSyncStats,
      failedCount: 0,
      isolatedPassages: [],
      lastError: null,
    };
    return deleted;
  }

  dispose(): void {
    this._disposed = true;
    this.vectors.close();
  }

  isDisposed(): boolean {
    return this._disposed || this.vectors.isClosed();
  }

  deleteForDocuments(documentIds: readonly string[]): number {
    return this.isDisposed() ? 0 : this.vectors.deleteByDocumentIds(documentIds);
  }

  pruneToActiveDocuments(): number {
    if (this.isDisposed()) return 0;
    const ignorePaths = this.store.getOntology().ignore_paths;
    const activeIds = new Set<string>();
    for (const [docId, doc] of this.store.documentsById.entries()) {
      if (this.isDocActive(doc, ignorePaths)) activeIds.add(docId);
    }
    return this.vectors.pruneAbsentDocuments(activeIds);
  }

  private mergePendingScope(documentIds?: readonly string[]): void {
    if (!documentIds) {
      this._pendingDocIds = "all";
      return;
    }
    if (this._pendingDocIds === "all") return;
    if (!this._pendingDocIds) this._pendingDocIds = new Set(documentIds);
    else for (const id of documentIds) this._pendingDocIds.add(id);
  }

  /**
   * 同步缺失或 `passage_hash` 已变化的原段向量（单飞合并并发触发）。
   * 返回本次实际写入的向量条数。
   */
  async syncIncremental(documentIds?: readonly string[]): Promise<number> {
    if (this.isDisposed()) return 0;
    this.mergePendingScope(documentIds);
    if (this._inFlight) return this._inFlight;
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
      if (this._inFlight === run) this._inFlight = null;
    }
  }

  private async runOnce(documentIds?: readonly string[]): Promise<number> {
    const gen = this._generation;
    if (this.isDisposed()) return 0;
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return 0;

    this.pruneToActiveDocuments();

    if (!this.localSecurity.isEmbeddingIndexEnabled()) {
      return 0;
    }

    const { slot, apiKey } = this.resolveSlot();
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
    const candidates: EmbeddingCandidate[] = [];

    for (const row of passagesEngine.iterateAll()) {
      const doc = this.store.documentsById.get(row.document_id);
      if (!doc || !this.isDocActive(doc, ignorePaths)) continue;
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
    let lastError: string | null = null;
    const isolatedPassages: IsolatedEmbeddingPassage[] = [];
    for (let offset = 0; offset < pending.length; offset += DEFAULT_BATCH_SIZE) {
      if (this.isDisposed() || this._generation !== gen) return written;
      const batch = pending.slice(offset, offset + DEFAULT_BATCH_SIZE);
      const outcome = await upsertBatchWithIsolation({
        batch,
        slot,
        apiKey,
        vectors: this.vectors,
        isDisposed: () => this.isDisposed() || this._generation !== gen,
        isolatedPassages,
      });
      written += outcome.written;
      if (outcome.abortRound) {
        lastError = outcome.roundError;
        break;
      }
    }
    if (this.isDisposed() || this._generation !== gen) return written;
    this._lastSyncStats = {
      written,
      failedCount: isolatedPassages.length,
      isolatedPassages,
      lastError,
    };
    return written;
  }

  createVectorRecallProvider(): VectorRecallProvider {
    return {
      recall: async (query: string, limit: number): Promise<VectorRecallResult> => {
        if (this.isDisposed()) {
          return { hits: [], degraded_reason: "embedding_not_configured" };
        }
        const { slot, apiKey } = this.resolveSlot();
        if (!slot.enabled) {
          return { hits: [], degraded_reason: "embedding_not_configured" };
        }
        if (!this.localSecurity.isEmbeddingIndexEnabled()) {
          return { hits: [], degraded_reason: "embedding_not_enabled" };
        }
        const slotKey = `${slot.base_url}|${slot.model}`;
        if (slotKey !== this._cooldownSlotKey) {
          this._queryCooldownUntil = 0;
          this._cooldownSlotKey = slotKey;
        }
        if (Date.now() < this._queryCooldownUntil) {
          return { hits: [], degraded_reason: this._queryCooldownReason };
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
          const timeoutMs = this.getQueryMs(
            this.options.queryTimeoutMs,
            "CHEESES_EMBEDDING_QUERY_TIMEOUT_MS",
            DEFAULT_EMBEDDING_QUERY_TIMEOUT_MS,
          );
          const result = await callEmbeddings({
            slot,
            apiKey,
            inputs: [guardedQuery],
            timeoutMs,
            quietErrors: true,
          });
          if (this.isDisposed()) {
            return { hits: [], degraded_reason: "embedding_not_configured" };
          }
          this._queryCooldownUntil = 0;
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
          const cooldownMs = this.getQueryMs(
            this.options.queryCooldownMs,
            "CHEESES_EMBEDDING_QUERY_COOLDOWN_MS",
            DEFAULT_EMBEDDING_QUERY_COOLDOWN_MS,
          );
          this._queryCooldownUntil = Date.now() + cooldownMs;
          this._queryCooldownReason = degraded;
          logger.warn(
            { degraded_reason: degraded, cooldown_ms: cooldownMs },
            "Embedding query recall degraded; entering short cooldown",
          );
          return { hits: [], degraded_reason: degraded };
        }
      },
    };
  }
}
