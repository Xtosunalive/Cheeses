import {
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type DecisionEntry,
  SPEC_VERSION,
  normalizeTerm,
} from "@cheeses/shared";
import { confirmConceptImpl } from "./command-concepts.js";
import { isPendingDraftReadyToConfirm } from "./command-pending.js";
import type { CommandKernel } from "./command.js";
import { isPendingEvidenceQuarantined } from "./ignore-paths.js";
import { createDefaultDecisionsFile, loadDecisionsFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import type { ActorFilter } from "./member-source-dirs.js";
import { buildRejectionDecision } from "./normalize.js";
import { suggestedDomainIdsForConfirm } from "./pending-domain-suggestion.js";

/**
 * v1.4 M14c 批量确认与批量忽略原语（ADR-085，经准确率门禁签字后解锁；在 Command 串行队列内执行）：
 * - `batchConfirmPendingConceptsImpl`：逐条校验 VAL-03（未满足或已不存在记入 `skipped[]`
 *   而不中断其余合法条目），合法条目复用 `confirmConceptImpl` 依次落盘概念页；知识域逐条
 *   采用各自首个建议域（无建议落默认域，`ADR-095` ④；域已失效由 `confirmConceptImpl`
 *   的 `validateDomainIdsExist` 兜底记入 `skipped[]`）；
 * - `batchRejectPendingConceptsImpl`：在单次 Command 任务内汇总全部合法候选的永久驳回指纹，
 *   **单次原子写 `ontology/decisions.yaml`**（不递增 ontology_version），随后单事务级联清理
 *   `pending_concepts / synonym_clusters / pending_relations`。
 */

function dedupePendingKeys(rawKeys: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawKeys) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const norm = normalizeTerm(trimmed) || trimmed;
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

export async function batchConfirmPendingConceptsImpl(
  kernel: CommandKernel,
  input: BatchPendingKeysRequest,
  actorUserId?: string,
  actor?: ActorFilter,
  fallbackSummaries?: ReadonlyMap<string, string>,
): Promise<BatchConfirmConceptsResponse> {
  const keys = dedupePendingKeys(input.pending_keys);
  const confirmed: BatchConfirmConceptsResponse["confirmed"] = [];
  const skipped: BatchConfirmConceptsResponse["skipped"] = [];

  const ignorePaths = kernel.store.getOntology().ignore_paths ?? [];

  for (const rawKey of keys) {
    const pending =
      kernel.store.getPendingConcept(rawKey) ??
      kernel.store.getPendingConcept(normalizeTerm(rawKey));
    if (!pending) {
      skipped.push({ pending_key: rawKey, reason: "待确认候选不存在或已被处理" });
      continue;
    }
    if (
      isPendingEvidenceQuarantined(
        pending.evidence,
        ignorePaths,
        (id) => kernel.store.getDocumentById(id)?.document,
      )
    ) {
      skipped.push({
        pending_key: pending.pending_key,
        reason: "来源目录已被排除，无法批量确认",
      });
      continue;
    }
    const effectiveSummary =
      (pending.draft_summary ?? "").trim() ||
      (fallbackSummaries?.get(pending.pending_key) ?? "").trim();
    if (!isPendingDraftReadyToConfirm(pending, effectiveSummary)) {
      skipped.push({
        pending_key: pending.pending_key,
        reason: "缺少简介或来源出处",
      });
      continue;
    }
    try {
      // ADR-095 ④：未显式指定知识域时逐条采用各自首个建议域（与读侧「建议归入」组头同口径）
      const res = await confirmConceptImpl(
        kernel,
        {
          pending_key: pending.pending_key,
          name: pending.name.trim(),
          aliases: pending.draft_aliases ?? [],
          summary: effectiveSummary,
          key_points: (pending.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean),
          tags: [],
          properties: pending.draft_properties ?? {},
          evidence: pending.evidence,
          domain_ids: suggestedDomainIdsForConfirm(kernel.store, pending.evidence, actor),
        },
        actorUserId,
      );
      confirmed.push({
        pending_key: pending.pending_key,
        concept_id: res.concept.id,
        name: res.concept.name,
      });
    } catch (err) {
      skipped.push({
        pending_key: pending.pending_key,
        reason: err instanceof CheesesError ? err.message : "校验未通过，已跳过",
      });
    }
  }

  return {
    confirmed,
    skipped,
    ontology_version: kernel.store.getMeta().currentOntologyVersion,
  };
}

export async function batchRejectPendingConceptsImpl(
  kernel: CommandKernel,
  input: BatchPendingKeysRequest,
): Promise<BatchRejectConceptsResponse> {
  const keys = dedupePendingKeys(input.pending_keys);
  const rejectedKeys: string[] = [];
  const skipped: BatchRejectConceptsResponse["skipped"] = [];

  const loaded = loadDecisionsFile(kernel.libraryRealDir);
  const baseDecisions: DecisionEntry[] = loaded.exists
    ? [...loaded.file.decisions]
    : [...createDefaultDecisionsFile().decisions];
  const existingKeys = new Set(
    baseDecisions.map(
      (entry) =>
        `${entry.kind}|${entry.fingerprint}|${entry.document_id ?? ""}|${entry.document_hash ?? ""}`,
    ),
  );
  const now = new Date().toISOString();

  const ignorePaths = kernel.store.getOntology().ignore_paths ?? [];

  for (const rawKey of keys) {
    const pending =
      kernel.store.getPendingConcept(rawKey) ??
      kernel.store.getPendingConcept(normalizeTerm(rawKey));
    if (!pending) {
      skipped.push({ pending_key: rawKey, reason: "待确认候选不存在或已被处理" });
      continue;
    }
    if (
      isPendingEvidenceQuarantined(
        pending.evidence,
        ignorePaths,
        (id) => kernel.store.getDocumentById(id)?.document,
      )
    ) {
      skipped.push({
        pending_key: pending.pending_key,
        reason: "来源目录已被排除，无法批量确认",
      });
      continue;
    }
    rejectedKeys.push(pending.pending_key);
    const seenDoc = new Set<string>();
    for (const ev of pending.evidence) {
      const docSig = `${ev.document_id}:${ev.content_hash}`;
      if (seenDoc.has(docSig)) continue;
      seenDoc.add(docSig);
      const entry = buildRejectionDecision(pending.name, ev.document_id, ev.content_hash, now);
      const sig = `${entry.kind}|${entry.fingerprint}|${entry.document_id ?? ""}|${entry.document_hash ?? ""}`;
      if (!existingKeys.has(sig)) {
        existingKeys.add(sig);
        baseDecisions.push(entry);
      }
    }
  }

  if (rejectedKeys.length > 0) {
    await kernel.atomicWriteRel(
      "ontology/decisions.yaml",
      serializeYamlFile({ spec_version: SPEC_VERSION, decisions: baseDecisions }),
    );
    kernel.store.setDecisions(baseDecisions);
    kernel.store.removePendingsWithCascade(rejectedKeys);
  }

  return { rejected_keys: rejectedKeys, skipped };
}
