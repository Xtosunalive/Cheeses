import {
  type AiModelSlot,
  type Concept,
  type OntologyFile,
  type PendingConcept,
  normalizeTerm,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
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
 * 阶段 2（跨篇同义归并，契约 01 R9 阶段 2 / ADR-052 / ADR-058）：块级发现结束后，当本次扫描
 * 覆盖 ≥2 篇文档且独立 `clustering` 槽位已启用时，对通过知识域授权硬门的全量 LLM 发现
 * pending 候选与已授权已确认概念做一次独立归并调用：
 * - 知识域 Fail-Closed：候选来源文档须全部 `ai_accessible_all=1` 且未拉黑，已确认概念须
 *   `ai_accessible_all=1`，私有/撤权/拉黑条目 0 出域；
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

/** 候选出域授权硬门（Fail-Closed）：证据非空且每条来源文档均已授权且未拉黑。 */
function isPendingAuthorizedForClustering(
  pending: PendingConcept,
  store: ReadModelStore,
  ignorePaths: OntologyFile["ignore_paths"],
): boolean {
  if (pending.evidence.length === 0) {
    return false;
  }
  return pending.evidence.every((ev) => {
    const doc = store.getDocumentById(ev.document_id);
    if (!doc) {
      return false;
    }
    return (
      doc.ai_accessible_all === 1 &&
      !doc.document.excluded_by_blacklist &&
      !isBlacklistedRelPath(doc.document.relative_path, ignorePaths)
    );
  });
}

/** 已确认概念出域授权硬门（Fail-Closed）：仅允许 `ai_accessible_all=1` 概念出域参与归并。 */
function isCertifiedAuthorizedForClustering(concept: Concept, store: ReadModelStore): boolean {
  const runtime = store.getConceptById(concept.id);
  return runtime !== undefined && runtime.ai_accessible_all === 1;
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
  const ignorePaths = deps.ontology.ignore_paths;
  // 归并素材 = 本库全部通过授权门的 LLM 发现候选（同名重复扫描不更换归属 run，且私有/撤权/拉黑 0 出域）
  const candidates = store
    .listPendingConcepts()
    .filter(
      (p) =>
        p.origin === "llm_discovery" && isPendingAuthorizedForClustering(p, store, ignorePaths),
    );
  const authorizedCertified = deps.certified.filter((c) =>
    isCertifiedAuthorizedForClustering(c, store),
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
