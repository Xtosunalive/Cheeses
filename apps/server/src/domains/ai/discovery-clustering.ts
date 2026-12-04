import { type AiModelSlot, type Concept, type OntologyFile, normalizeTerm } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import { type DiscoveryPersistDeps, gateAndStoreClusters } from "./discovery-persist.js";
import type { PiiGuard } from "./pii-guard.js";
import {
  CLUSTERING_SYSTEM_PROMPT,
  type LlmClusteringOutput,
  LlmClusteringOutputSchema,
  buildClusteringUserMessage,
  buildValidationRetryMessage,
} from "./prompt-fence.js";

/**
 * 阶段 2（跨篇同义归并，契约 01 R9 阶段 2 / ADR-052）：块级发现结束后，当本次扫描
 * 覆盖 ≥2 篇文档时，对全部 LLM 发现 pending 候选做一次独立归并调用——块级调用只见
 * 单篇上下文，跨篇同义词对（如 A 篇「JWT」/ B 篇「JSON Web Token」）只有在此处才能
 * 被识别；素材取全量候选池（同名重复扫描不更换归属 run，只看本次新增将永远无法归并）。
 * 产出复用 gateAndStoreClusters（merge_pending / attach_certified 判定与去重签名），
 * 阶段失败仅记审计并返回 0，绝不致整跑失败、绝不写真身。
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

export async function runCrossDocSynonymClustering(deps: CrossDocClusteringDeps): Promise<number> {
  if (deps.ontology.ai_preferences?.enable_synonym_clustering === false) {
    return 0;
  }
  // 跨篇语义门槛：单篇发现不存在「跨篇」，不消耗归并调用
  if (deps.documentCount < 2) {
    return 0;
  }
  // 归并素材 = 本库全部 LLM 发现候选（契约 R9 阶段 2「对 pending 候选识别同义归并组」；
  // 同名重复扫描不会更换候选归属 run，若只看本次新增，重复扫描将永远无法跨篇归并）
  const candidates = deps.persistDeps.store
    .listPendingConcepts()
    .filter((p) => p.origin === "llm_discovery");
  // 触发条件：≥2 个候选可互归并；或新候选可并入库内已有已确认概念（attach_certified）
  const canMerge = candidates.length >= 2 || (candidates.length >= 1 && deps.certified.length > 0);
  if (!canMerge) {
    return 0;
  }

  const messages: ReadonlyArray<{
    readonly role: "system" | "user" | "assistant";
    readonly content: string;
  }> = [
    { role: "system", content: CLUSTERING_SYSTEM_PROMPT },
    {
      role: "user",
      content: buildClusteringUserMessage({
        pendingLines: candidates.map((p) => {
          const summary = p.draft_summary ?? "";
          return summary.length > 0 ? `- ${p.name}：${summary.slice(0, 80)}` : `- ${p.name}`;
        }),
        certifiedLines: deps.certified.map((c) => `- [已确认] ${c.name}`),
      }),
    },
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
        certified: deps.certified,
        pendings: deps.persistDeps.store.listPendingConcepts(),
        runNames,
        runPendingKeyByName,
        restoreMap: [],
      },
      deps.persistDeps,
    );
    deps.auditor.appendClusteringAudit(
      result,
      "ok",
      `跨篇同义归并建议 ${added} 组（候选 ${candidates.length} 个，文档 ${deps.documentCount} 篇）`,
    );
    return added;
  } catch (err) {
    deps.auditor.appendClusteringAudit(
      null,
      "error",
      `跨篇归并调用失败：${err instanceof Error ? err.message.slice(0, 120) : "未知错误"}`,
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
