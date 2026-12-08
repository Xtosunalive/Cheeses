import {
  type Concept,
  type DecisionEntry,
  type Evidence,
  type OntologyFile,
  type PendingConcept,
  normalizeTerm,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  buildNameIndex,
  checkLlmEvidence,
  gateClusterCandidate,
  gateRelationCandidate,
  isConceptRejectedByDecisions,
  toGatedConcept,
} from "./discovery-gates.js";
import type { ChunkCallUnit, DocumentProcessPlan } from "./discovery-run-types.js";
import type { PiiGuard } from "./pii-guard.js";
import type { LlmDiscoveryOutput } from "./prompt-fence.js";

/**
 * M9 发现产出的确定性校验门 + 派生层落库（ADR-052 / VAL-08；从 discovery-pipeline
 * 拆出保持单文件 ≤400 行）：概念证据字节级核验与驳回指纹过滤、候选关系上下文端点 /
 * `ai_candidate` / 关系驳回指纹门与证据核验、同义归并组解析去重；回包占位符经当次
 * 内存还原（0 残留）。全部仅写 `.cheeses/index.sqlite`，绝不触真身。
 */

export interface DiscoveryPersistDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly runId: string;
}

function mergeEvidenceList(
  existing: readonly Evidence[],
  incoming: readonly Evidence[],
): Evidence[] {
  const seen = new Set(existing.map((ev) => `${ev.document_id}\0${ev.locator}\0${ev.excerpt}`));
  const merged = [...existing];
  for (const ev of incoming) {
    const key = `${ev.document_id}\0${ev.locator}\0${ev.excerpt}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ev);
    }
  }
  return merged;
}

export function gateAndStoreConcept(
  concept: LlmDiscoveryOutput["concepts"][number],
  unit: ChunkCallUnit,
  plan: DocumentProcessPlan,
  docRuntime: NonNullable<ReturnType<ReadModelStore["getDocumentById"]>>,
  decisions: readonly DecisionEntry[],
  deps: DiscoveryPersistDeps,
  certified: readonly Concept[],
): { outcome: "added" | "exists" | "filtered"; name: string; pendingKey: string | null } {
  const evidenceGate = checkLlmEvidence({ evidence: concept.evidence, chunk: unit.chunk });
  if (!evidenceGate.ok) {
    return { outcome: "filtered", name: concept.name, pendingKey: null };
  }
  // 回包当次内存还原（ADR-051）：候选名（含 PII 占位符形态）先还原为原文再入派生层
  const restoredName = deps.piiGuard.restore(concept.name, unit.restoreMap).trim();
  if (
    isConceptRejectedByDecisions({
      name: restoredName,
      documentId: plan.documentId,
      contentHash: plan.contentHash,
      decisions,
    })
  ) {
    return { outcome: "filtered", name: restoredName, pendingKey: null };
  }
  const norm = normalizeTerm(restoredName);
  if (norm.length === 0) {
    return { outcome: "filtered", name: restoredName, pendingKey: null };
  }
  const certifiedHit = certified.some(
    (c) =>
      normalizeTerm(c.name) === norm || c.aliases.some((alias) => normalizeTerm(alias) === norm),
  );
  if (certifiedHit) {
    return { outcome: "exists", name: restoredName, pendingKey: null };
  }
  const gated = toGatedConcept(
    concept,
    // M18（ADR-093）：evidence 软上限 ≤3——硬门全量核验后落库截前 3 条（最强证据优先）
    concept.evidence
      .slice(0, 3)
      .map(
        (ev): Evidence => ({
          document_id: plan.documentId,
          relative_path: docRuntime.document.relative_path,
          content_hash: plan.contentHash,
          locator: ev.locator.trim(),
          excerpt: deps.piiGuard.restore(ev.excerpt, unit.restoreMap),
        }),
      ),
  );
  const restoredSummary = deps.piiGuard.restore(gated.draft_summary, unit.restoreMap).trim();
  const restoredProperties: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(gated.draft_properties)) {
    restoredProperties[key] =
      typeof value === "string" ? deps.piiGuard.restore(value, unit.restoreMap) : value;
  }
  const restoredKeyPoints = gated.draft_key_points
    .map((point) => deps.piiGuard.restore(point, unit.restoreMap).trim())
    .filter(Boolean);

  const existingPending = deps.store.getPendingConcept(norm);
  if (existingPending) {
    // 已有待确认候选（如扫盘双链 wikilink 或划词速收 manual_selection）若缺简介/要点草稿，
    // 用本轮 AI 提炼结果回填并合并证据；wikilink 同步升级为 llm_discovery 避免重扫清空草稿。
    const existingSummary = (existingPending.draft_summary ?? "").trim();
    const existingKeyPoints = (existingPending.draft_key_points ?? [])
      .map((point) => point.trim())
      .filter(Boolean);
    const needsEnrich =
      (existingSummary.length === 0 && restoredSummary.length > 0) ||
      (existingKeyPoints.length === 0 && restoredKeyPoints.length > 0);
    if (needsEnrich) {
      const enriched: PendingConcept = {
        ...existingPending,
        origin: existingPending.origin === "wikilink" ? "llm_discovery" : existingPending.origin,
        run_id: existingPending.run_id || deps.runId,
        draft_summary: existingSummary.length > 0 ? existingPending.draft_summary : restoredSummary,
        draft_key_points: existingKeyPoints.length > 0 ? existingKeyPoints : restoredKeyPoints,
        draft_properties: {
          ...restoredProperties,
          ...(existingPending.draft_properties ?? {}),
        },
        evidence: mergeEvidenceList(existingPending.evidence, gated.evidence),
      };
      deps.store.upsertPendingConcept(enriched);
    }
    return { outcome: "exists", name: restoredName, pendingKey: existingPending.pending_key };
  }
  const pending: PendingConcept = {
    pending_key: norm,
    origin: "llm_discovery",
    run_id: deps.runId,
    name: restoredName,
    certification: "pending",
    draft_summary: restoredSummary,
    draft_key_points: restoredKeyPoints,
    draft_properties: restoredProperties,
    evidence: gated.evidence,
  };
  deps.store.upsertPendingConcept(pending);
  return { outcome: "added", name: restoredName, pendingKey: norm };
}

export function gateAndStoreRelations(
  relations: LlmDiscoveryOutput["relations"],
  ctx: {
    readonly chunk: ChunkCallUnit["chunk"];
    readonly contextNames: ReadonlySet<string>;
    readonly ontology: OntologyFile;
    readonly decisions: readonly DecisionEntry[];
    readonly certified: readonly Concept[];
    readonly runNames: readonly string[];
    readonly runPendingKeyByName: ReadonlyMap<string, string>;
    readonly plan: DocumentProcessPlan;
    readonly docRuntime: NonNullable<ReturnType<ReadModelStore["getDocumentById"]>>;
    readonly restoreMap: ReadonlyArray<{
      readonly placeholder: string;
      readonly original: string;
    }>;
  },
  deps: DiscoveryPersistDeps,
): number {
  const nameIndex = buildNameIndex({
    certifiedConcepts: ctx.certified,
    pendingConcepts: deps.store.listPendingConcepts(),
    runCandidateNames: ctx.runNames,
    runPendingKeyByName: ctx.runPendingKeyByName,
  });
  const existing = deps.store.listPendingRelations();
  let added = 0;
  for (const candidate of relations) {
    const gate = gateRelationCandidate({
      candidate,
      chunk: ctx.chunk,
      contextNames: ctx.contextNames,
      ontology: ctx.ontology,
      decisions: ctx.decisions,
      nameIndex,
    });
    if (!gate.ok) {
      continue;
    }
    // VAL-08：候选关系证据同样必须逐字落在本次上下文中，幻觉证据整条拦截
    const relationEvidenceGate = checkLlmEvidence({
      evidence: candidate.evidence,
      chunk: ctx.chunk,
    });
    if (!relationEvidenceGate.ok) {
      continue;
    }
    const duplicate = existing.some(
      (rel) =>
        rel.relation_type === gate.value.relationType &&
        rel.source_ref === gate.value.source.ref &&
        rel.target_ref === gate.value.target.ref,
    );
    if (duplicate) {
      continue;
    }
    const evidence: Evidence[] = candidate.evidence.slice(0, 3).map((ev) => ({
      document_id: ctx.plan.documentId,
      relative_path: ctx.docRuntime.document.relative_path,
      content_hash: ctx.plan.contentHash,
      locator: ev.locator.trim(),
      excerpt: deps.piiGuard.restore(ev.excerpt, ctx.restoreMap),
    }));
    const row = {
      pending_rel_id: crypto.randomUUID(),
      run_id: deps.runId,
      source_ref_kind: gate.value.source.ref_kind,
      source_ref: gate.value.source.ref,
      source_name: gate.value.source.name,
      target_ref_kind: gate.value.target.ref_kind,
      target_ref: gate.value.target.ref,
      target_name: gate.value.target.name,
      relation_type: gate.value.relationType,
      rationale: deps.piiGuard.restore(gate.value.rationale, ctx.restoreMap),
      evidence,
      created_at: new Date().toISOString(),
    };
    deps.store.insertPendingRelation(row);
    existing.push({ ...row });
    added += 1;
  }
  return added;
}

export function gateAndStoreClusters(
  clusters: LlmDiscoveryOutput["clusters"],
  ctx: {
    readonly certified: readonly Concept[];
    readonly pendings: readonly PendingConcept[];
    readonly runNames: readonly string[];
    readonly runPendingKeyByName: ReadonlyMap<string, string>;
    readonly restoreMap: ReadonlyArray<{
      readonly placeholder: string;
      readonly original: string;
    }>;
  },
  deps: DiscoveryPersistDeps,
): number {
  const nameIndex = buildNameIndex({
    certifiedConcepts: ctx.certified,
    pendingConcepts: ctx.pendings,
    runCandidateNames: ctx.runNames,
    runPendingKeyByName: ctx.runPendingKeyByName,
  });
  const existing = deps.store.listSynonymClusters();
  let added = 0;
  for (const rawCandidate of clusters) {
    const candidate =
      ctx.restoreMap.length > 0
        ? {
            primary_name: deps.piiGuard.restore(rawCandidate.primary_name, ctx.restoreMap),
            member_names: rawCandidate.member_names.map((member) =>
              deps.piiGuard.restore(member, ctx.restoreMap),
            ),
            rationale: deps.piiGuard.restore(rawCandidate.rationale, ctx.restoreMap),
          }
        : rawCandidate;
    const gate = gateClusterCandidate({ candidate, nameIndex });
    if (!gate.ok) {
      continue;
    }
    const signature = clusterSignature(
      gate.value.target_mode,
      gate.value.primary_key,
      gate.value.member_pending_keys,
    );
    if (
      existing.some(
        (cluster) =>
          clusterSignature(
            cluster.target_mode,
            cluster.primary_key,
            cluster.member_pending_keys,
          ) === signature,
      )
    ) {
      continue;
    }
    deps.store.insertSynonymCluster({
      cluster_id: crypto.randomUUID(),
      run_id: deps.runId,
      target_mode: gate.value.target_mode,
      primary_key: gate.value.primary_key,
      member_pending_keys: gate.value.member_pending_keys,
      rationale: candidate.rationale,
      created_at: new Date().toISOString(),
    });
    existing.push({
      cluster_id: "",
      run_id: deps.runId,
      target_mode: gate.value.target_mode,
      primary_key: gate.value.primary_key,
      member_pending_keys: gate.value.member_pending_keys,
      rationale: candidate.rationale,
      created_at: "",
    });
    added += 1;
  }
  return added;
}

function clusterSignature(mode: string, primaryKey: string, memberKeys: readonly string[]): string {
  return `${mode}|${primaryKey}|${[...memberKeys].sort().join(",")}`;
}
