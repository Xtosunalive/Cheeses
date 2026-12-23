import {
  type AiModelSlot,
  type Concept,
  type DecisionEntry,
  type OntologyFile,
  normalizeTerm,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { readCachedChunkOutput, writeCachedChunkOutput } from "./discovery-chunk-cache.js";
import { buildContextNameSet } from "./discovery-gates.js";
import { type DiscoveryLlmCaller, callDiscoveryChunk } from "./discovery-llm-call.js";
import {
  gateAndStoreClusters,
  gateAndStoreConcept,
  gateAndStoreRelations,
} from "./discovery-persist.js";
import type { DocumentProcessPlan } from "./discovery-run-types.js";
import type { DiscoveryHistorySupplementRef } from "./discovery-run-types.js";
import type { PiiGuard } from "./pii-guard.js";
import type { LlmDiscoveryOutput } from "./prompt-fence.js";

export interface DocumentPlanContext {
  readonly store: ReadModelStore;
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly ontology: OntologyFile;
  readonly decisions: readonly DecisionEntry[];
  readonly certified: readonly Concept[];
  readonly relationTypeLines: readonly string[];
  readonly preferencePrefix: string;
  readonly runId: string;
  readonly llm: { readonly callLlm: DiscoveryLlmCaller; readonly auditor: DiscoveryRunAuditor };
  readonly persistDeps: {
    readonly store: ReadModelStore;
    readonly piiGuard: PiiGuard;
    readonly runId: string;
  };
  /** v3.0 M22（AC-R9-12）：块级派生缓存键参数；提供时命中跳过 LLM、成功结果落缓存。 */
  readonly chunkCache?: {
    readonly modelId: string;
    readonly promptVer: string;
    /** true（如 force 强制重跑）时跳过缓存读，但成功结果仍刷新缓存。 */
    readonly bypassRead?: boolean;
  };
  /**
   * v3.7 W5：历史补料发送/重试前重查（许可/源/范围/隐私）；false 即本次剥除补料发送。
   * 真实装配由组合根注入（documents 域实现）；纯单测缺省视为通过（计划期已核）。
   */
  readonly historyRecheck?: (
    supplement: DiscoveryHistorySupplementRef,
  ) => Promise<DiscoveryHistorySupplementRef | null>;
}

export async function executeDocumentPlan(
  plan: DocumentProcessPlan,
  ctx: DocumentPlanContext,
): Promise<{
  pendingAdded: number;
  clustersAdded: number;
  pendingRelationsAdded: number;
  filtered: number;
  failedBatches: number;
  /** M18 / ADR-093：本篇中正常未闭合经补齐后重过硬门的批次数。 */
  repairedBatches: number;
  /** M18 / ADR-093：本篇中缩量重试仍截断被诚实作废的批次数（>0 即不推进完成水位）。 */
  truncatedBatches: number;
  /** v3.0 M22：本篇命中块级缓存跳过 LLM 的块数与总块数。 */
  cachedChunks: number;
  totalChunks: number;
}> {
  const docRuntime = ctx.store.getDocumentById(plan.documentId);
  const result = {
    pendingAdded: 0,
    clustersAdded: 0,
    pendingRelationsAdded: 0,
    filtered: 0,
    failedBatches: 0,
    repairedBatches: 0,
    truncatedBatches: 0,
    cachedChunks: 0,
    totalChunks: plan.units.length,
  };
  if (!docRuntime?.content_markdown) {
    return result;
  }
  const prefs = ctx.ontology.ai_preferences;
  const runPendingKeyByName = new Map<string, string>();

  for (let chunkIndex = 0; chunkIndex < plan.units.length; chunkIndex++) {
    const unit = plan.units[chunkIndex]!;
    const cacheKey = ctx.chunkCache
      ? {
          doc_hash: plan.contentHash,
          chunk_index: chunkIndex,
          model_id: ctx.chunkCache.modelId,
          prompt_ver: ctx.chunkCache.promptVer,
        }
      : null;

    let parsed: LlmDiscoveryOutput | null =
      cacheKey && !ctx.chunkCache?.bypassRead && !unit.historySupplement
        ? readCachedChunkOutput(ctx.store, cacheKey)
        : null;
    if (parsed) {
      result.cachedChunks += 1;
    } else {
      const outcome = await callDiscoveryChunk(
        unit,
        {
          slot: ctx.slot,
          apiKey: ctx.apiKey,
          relationTypeLines: ctx.relationTypeLines,
          preferencePrefix: ctx.preferencePrefix,
          historyRecheck: ctx.historyRecheck,
        },
        ctx.llm,
      );
      if (!outcome.output) {
        result.failedBatches += 1;
        if (outcome.status === "truncated") {
          result.truncatedBatches += 1;
        }
        continue;
      }
      // W5（采纳前复核）：携带补料的块在写入/水位前最后一次复核；失效即本块
      // 失败（零写入零缓存零水位），旧响应绝不在授权变化后被采纳。
      if (unit.historySupplement) {
        const prePersist = (await ctx.historyRecheck?.(unit.historySupplement)) ?? null;
        if (prePersist == null) {
          result.failedBatches += 1;
          continue;
        }
      }
      if (outcome.status === "repaired") {
        result.repairedBatches += 1;
      }
      parsed = outcome.output;
      // W5（UI-R9-03）：携带历史补料的请求旁路块缓存**读写**——旧分块缓存与文档完成
      // 标记不得证明本次已核，补料内容随许可/源实时变化，绝不可被后续无补料请求复用。
      if (cacheKey && !unit.historySupplement) {
        writeCachedChunkOutput(ctx.store, cacheKey, parsed);
      }
    }
    const runNames: string[] = [];
    for (const concept of parsed.concepts) {
      const gate = gateAndStoreConcept(
        concept,
        unit,
        plan,
        docRuntime,
        ctx.decisions,
        ctx.persistDeps,
        ctx.certified,
      );
      if (gate.outcome === "added") {
        result.pendingAdded += 1;
      } else if (gate.outcome === "filtered") {
        result.filtered += 1;
        continue;
      }
      runNames.push(gate.name);
      if (gate.pendingKey) {
        runPendingKeyByName.set(normalizeTerm(gate.name), gate.pendingKey);
      }
    }

    const contextNames = buildContextNameSet({
      fedText: unit.groundingReferenceBlock
        ? `${unit.groundingReferenceBlock}\n\n${unit.chunk.fed_text}`
        : unit.chunk.fed_text,
      runCandidateNames: runNames,
      certifiedConcepts: ctx.certified,
      pendingConcepts: ctx.store.listPendingConcepts(),
    });

    if (prefs?.enable_relation_candidates !== false && parsed.relations.length > 0) {
      result.pendingRelationsAdded += gateAndStoreRelations(
        parsed.relations,
        {
          chunk: unit.chunk,
          contextNames,
          ontology: ctx.ontology,
          decisions: ctx.decisions,
          certified: ctx.certified,
          runNames,
          runPendingKeyByName,
          plan,
          docRuntime,
          restoreMap: unit.restoreMap,
        },
        ctx.persistDeps,
      );
    }
    if (prefs?.enable_synonym_clustering !== false && parsed.clusters.length > 0) {
      result.clustersAdded += gateAndStoreClusters(
        parsed.clusters,
        {
          certified: ctx.certified,
          pendings: ctx.store.listPendingConcepts(),
          runNames,
          runPendingKeyByName,
          restoreMap: unit.restoreMap,
        },
        ctx.persistDeps,
      );
    }
  }
  return result;
}
