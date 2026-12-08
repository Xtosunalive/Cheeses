import {
  type AiModelSlot,
  type Concept,
  type DecisionEntry,
  type OntologyFile,
  normalizeTerm,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { buildContextNameSet } from "./discovery-gates.js";
import { type DiscoveryLlmCaller, callDiscoveryChunk } from "./discovery-llm-call.js";
import {
  gateAndStoreClusters,
  gateAndStoreConcept,
  gateAndStoreRelations,
} from "./discovery-persist.js";
import type { DocumentProcessPlan } from "./discovery-run-types.js";
import type { PiiGuard } from "./pii-guard.js";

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
  };
  if (!docRuntime?.content_markdown) {
    return result;
  }
  const prefs = ctx.ontology.ai_preferences;
  const runPendingKeyByName = new Map<string, string>();

  for (const unit of plan.units) {
    const outcome = await callDiscoveryChunk(
      unit,
      {
        slot: ctx.slot,
        apiKey: ctx.apiKey,
        relationTypeLines: ctx.relationTypeLines,
        preferencePrefix: ctx.preferencePrefix,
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
    if (outcome.status === "repaired") {
      result.repairedBatches += 1;
    }
    const parsed = outcome.output;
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
