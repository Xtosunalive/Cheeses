import {
  type AiModelSlot,
  type Concept,
  type OntologyFile,
  type PendingConcept,
  normalizeTerm,
} from "@cheeses/shared";
import {
  type PolicyEgress,
  type PolicyFacts,
  classifyEgress,
  evaluatePolicy,
} from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import { type DiscoveryPersistDeps, gateAndStoreClusters } from "./discovery-persist.js";
import {
  CLUSTERING_SYSTEM_PROMPT,
  type LlmClusteringOutput,
  LlmClusteringOutputSchema,
  buildClusteringUserMessage,
  buildValidationRetryMessage,
} from "./prompt-fence.js";

/**
 * 阶段 2（跨篇同义归并，契约 01 R9 阶段 2 / ADR-052 / ADR-058 / v1.3 ADR-073）：块级发现
 * 结束后，当本次扫描覆盖 ≥2 篇文档且独立 `clustering` 槽位已启用时，对通过云端白名单
 * 硬门的全量 LLM 发现 pending 候选与已授权已确认概念做一次独立归并调用：
 * - 云端 Fail-Closed（core/policy 唯一口径）：候选与已确认概念的全部证据来源文档须
 *   `ai_batch_allowed=1`（云端白名单 ∩ 非黑名单唯一投影），范围外/撤权/拉黑条目 0 出域；
 * - PII 双模式守卫：发往云端前强制过 `piiGuard.guard()`（skip 整阶段跳过 0 出网并记审计；
 *   redact 占位符出域并在回包落库前当次内存还原，0 占位符落库）；
 * - 产出复用 gateAndStoreClusters（merge_pending / attach_certified 判定与去重签名），
 *   阶段失败仅记审计并返回 0，绝不致整跑失败、绝不写真身。
 */

export interface CrossDocClusteringDeps {
  readonly slot: AiModelSlot;
  readonly apiKey: string;
  readonly ontology: OntologyFile;
  readonly certified: readonly Concept[];
  readonly runId: string;
  readonly documentCount: number;
  readonly callLlm: DiscoveryLlmCaller;
  readonly auditor: DiscoveryRunAuditor;
  readonly persistDeps: DiscoveryPersistDeps;
}

/** 单条证据来源文档是否通过跨篇归并策略硬门（Fail-Closed，v1.3 core/policy 口径）：
 * 文档须存在且未拉黑，按当前归并槽位出网口径过 `ai.batch_compile` 裁决（云端严守白名单、
 * 本机回环免云端白名单仅守黑名单）。 */
function isEvidenceDocAllowedForClustering(
  docId: string,
  store: ReadModelStore,
  egress: PolicyEgress,
  facts: PolicyFacts,
): boolean {
  const doc = store.getDocumentById(docId);
  if (!doc || doc.document.excluded_by_blacklist) {
    return false;
  }
  return (
    evaluatePolicy(
      { kind: "local_owner" },
      "ai.batch_compile",
      {
        kind: "document",
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
      },
      egress,
      facts,
    ).decision === "allow"
  );
}

/** 候选出域授权硬门（Fail-Closed，v1.3 core/policy 口径）：证据非空且每条来源文档均通过策略门。 */
function isPendingAuthorizedForClustering(
  pending: PendingConcept,
  store: ReadModelStore,
  egress: PolicyEgress,
  facts: PolicyFacts,
): boolean {
  if (pending.evidence.length === 0) {
    return false;
  }
  return pending.evidence.every((ev) =>
    isEvidenceDocAllowedForClustering(ev.document_id, store, egress, facts),
  );
}

/** 已确认概念出域授权硬门（Fail-Closed，v1.3 core/policy 口径）：概念全部证据来源文档
 * 均通过策略门才参与归并（无证据概念 0 出域，零静默扩权）。 */
function isCertifiedAuthorizedForClustering(
  concept: Concept,
  store: ReadModelStore,
  egress: PolicyEgress,
  facts: PolicyFacts,
): boolean {
  if (concept.evidence.length === 0) {
    return false;
  }
  return concept.evidence.every((ev) =>
    isEvidenceDocAllowedForClustering(ev.document_id, store, egress, facts),
  );
}

export async function runCrossDocSynonymClustering(deps: CrossDocClusteringDeps): Promise<number> {
  if (!deps.slot.enabled) {
    return 0;
  }
  if (deps.ontology.ai_preferences?.enable_synonym_clustering === false) {
    return 0;
  }
  // 跨篇语义门槛：单篇发现不存在「跨篇」，不消耗归并调用
  if (deps.documentCount < 2) {
    return 0;
  }
  const { store, piiGuard } = deps.persistDeps;
  const clusteringEgress = classifyEgress(deps.slot.base_url);
  const clusteringFacts: PolicyFacts = {
    access_policy: store.getAccessPolicyState().access_policy,
    ignore_path_prefixes: deps.ontology.ignore_paths.map((entry) => entry.path_prefix),
  };
  // 归并素材 = 本库全部通过授权门的 LLM 发现候选（同名重复扫描不更换归属 run，且范围外/拉黑 0 出域）
  const candidates = store
    .listPendingConcepts()
    .filter(
      (p) =>
        p.origin === "llm_discovery" &&
        isPendingAuthorizedForClustering(p, store, clusteringEgress, clusteringFacts),
    );
  const authorizedCertified = deps.certified.filter((c) =>
    isCertifiedAuthorizedForClustering(c, store, clusteringEgress, clusteringFacts),
  );
  // 触发条件：≥2 个候选可互归并；或新候选可并入库内已有已授权已确认概念（attach_certified）
  const canMerge =
    candidates.length >= 2 || (candidates.length >= 1 && authorizedCertified.length > 0);
  if (!canMerge) {
    return 0;
  }

  const rawUserMessage = buildClusteringUserMessage({
    pendingLines: candidates.map((p) => {
      const summary = p.draft_summary ?? "";
      return summary.length > 0 ? `- ${p.name}：${summary.slice(0, 80)}` : `- ${p.name}`;
    }),
    certifiedLines: authorizedCertified.map((c) => `- [已确认] ${c.name}`),
  });

  // PII 双模式硬门（ADR-051）：云端发送前统一过 PiiGuard，绝不明文出域
  const piiDecision = piiGuard.guard(rawUserMessage, deps.slot.base_url);
  if (piiDecision.action === "skip") {
    deps.auditor.appendPiiAudit(
      "skipped",
      deps.runId,
      `跨篇归并含敏感项按策略自动跳过（${piiDecision.hit_summary}）`,
    );
    return 0;
  }
  if (piiDecision.action === "redact") {
    deps.auditor.appendPiiAudit(
      "ok",
      deps.runId,
      `跨篇归并自动脱敏 ${piiDecision.hit_count} 处后发送（回包当次还原）`,
    );
  }

  const messages: ReadonlyArray<{
    readonly role: "system" | "user" | "assistant";
    readonly content: string;
  }> = [
    { role: "system", content: CLUSTERING_SYSTEM_PROMPT },
    { role: "user", content: piiDecision.text },
  ];

  try {
    let result = await deps.callLlm({
      slot: deps.slot,
      apiKey: deps.apiKey,
      messages,
      responseFormat: { type: "json_object" },
    });
    let parsed = parseClusteringOutput(result.content);
    if (!parsed.ok) {
      deps.auditor.appendClusteringAudit(
        result,
        "error",
        `跨篇归并结构化输出非法，已回喂重试 1 次（${parsed.issue.slice(0, 60)}）`,
        deps.slot,
      );
      result = await deps.callLlm({
        slot: deps.slot,
        apiKey: deps.apiKey,
        messages: [
          ...messages,
          { role: "assistant", content: result.content },
          { role: "user", content: buildValidationRetryMessage(parsed.issue, "clustering") },
        ],
        responseFormat: { type: "json_object" },
      });
      parsed = parseClusteringOutput(result.content);
    }
    if (!parsed.ok) {
      deps.auditor.appendClusteringAudit(
        result,
        "error",
        "跨篇归并结构化输出连续 2 次非法，本阶段整批作废（不影响已抽取候选与关系）",
        deps.slot,
      );
      return 0;
    }

    const runNames = candidates.map((p) => p.name);
    const runPendingKeyByName = new Map(
      candidates.map((p) => [normalizeTerm(p.name), p.pending_key] as const),
    );
    const added = gateAndStoreClusters(
      parsed.value.clusters,
      {
        certified: authorizedCertified,
        pendings: candidates,
        runNames,
        runPendingKeyByName,
        restoreMap: piiDecision.restore_map,
      },
      deps.persistDeps,
    );
    deps.auditor.appendClusteringAudit(
      result,
      "ok",
      `跨篇同义归并建议 ${added} 组（候选 ${candidates.length} 个，文档 ${deps.documentCount} 篇）`,
      deps.slot,
    );
    return added;
  } catch (err) {
    deps.auditor.appendClusteringAudit(
      null,
      "error",
      `跨篇归并调用失败：${err instanceof Error ? err.message.slice(0, 120) : "未知错误"}`,
      deps.slot,
    );
    return 0;
  }
}

function parseClusteringOutput(
  content: string,
): { ok: true; value: LlmClusteringOutput } | { ok: false; issue: string } {
  try {
    const parsed = LlmClusteringOutputSchema.safeParse(JSON.parse(content) as unknown);
    if (parsed.success) {
      return { ok: true, value: parsed.data };
    }
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      issue: `${issue?.path.join(".") || "(根)"}: ${issue?.message ?? "schema 校验失败"}`,
    };
  } catch {
    return { ok: false, issue: "响应不是合法 JSON" };
  }
}
