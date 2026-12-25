import { type ConceptCard, DEFAULT_DOMAIN_ID, type PendingConcept } from "@cheeses/shared";
import { isPendingDraftReadyToConfirm } from "./command-pending.js";
import { alignEvidencePathToLiveDoc } from "./evidence-paths.js";
import { isPendingEvidenceQuarantined } from "./ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import { resolveSuggestedDomainIds } from "./pending-domain-suggestion.js";
import {
  type CardWithMeta,
  type ProjectionSource,
  resolveEvidencePaths,
} from "./projection-groups.js";
import type { RuntimeDocument } from "./read-model.js";
import { createVisibleDocShortNamePredicate } from "./visible-doc-link-filter.js";

/**
 * 待确认候选卡片投影（v2.0 `M17` 增补，`ADR-095`；从 `read-model-projections.ts` 拆出
 * 保持单文件 ≤ 400 行）：候选卡片恒 `certification: "pending"`，筛选用 `domainIds` 仍为
 * 默认域（`domain_id` 筛选口径不变），建议知识域走读侧字段
 * `card.suggested_domain_ids[]`（读取时推导，见 `pending-domain-suggestion.ts`）。
 */

export type PendingCardsSource = Pick<
  ProjectionSource,
  "pendingConcepts" | "documentsById" | "getOntology"
>;

export function hasAnyExistingEvidenceDoc(
  docs: ReadonlyMap<string, RuntimeDocument>,
  evidence: readonly { document_id: string }[],
): boolean {
  return evidence.length === 0 || evidence.some((ev) => docs.has(ev.document_id));
}

export function buildPendingEntries(
  source: PendingCardsSource,
  actor?: ActorFilter,
): CardWithMeta[] {
  const ignorePaths = source.getOntology().ignore_paths;
  const isVisibleDocShortName = createVisibleDocShortNamePredicate(
    source.documentsById,
    ignorePaths,
    actor,
  );
  const entries: CardWithMeta[] = [];

  const resolveDoc = (docId: string) => source.documentsById.get(docId)?.document;
  for (const pending of source.pendingConcepts.values()) {
    if ((pending.origin ?? "wikilink") === "wikilink" && isVisibleDocShortName(pending.name)) {
      continue;
    }
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) {
      continue;
    }
    if (!hasAnyExistingEvidenceDoc(source.documentsById, pending.evidence)) {
      continue;
    }
    if (!canActorSeeAuthor(actor, pending.owner_user_id)) {
      continue;
    }
    const hasDriftedSource = pending.evidence.some((ev) => {
      const doc = source.documentsById.get(ev.document_id);
      return doc?.document.status === "drifted";
    });
    const piiTagged = pending.evidence.some(
      (ev) => source.documentsById.get(ev.document_id)?.pii_tagged,
    );
    const evidencePaths = resolveEvidencePaths(source, pending.evidence, actor);
    const card: ConceptCard = {
      id: pending.pending_key,
      pending_key: pending.pending_key,
      name: pending.name,
      aliases: [],
      summary: "",
      key_points_preview: [],
      tags: [],
      certification: "pending",
      format_status: "valid",
      note_path: "",
      // v3.1 M25：候选卡统一携带生命周期（待确认候选无生命周期真身，恒为「启用中」）
      lifecycle: "active",
      properties_count: 0,
      relations_count: 0,
      evidence_count: pending.evidence.length,
      evidence_doc_count: evidencePaths.length,
      evidence_paths: evidencePaths,
      ...(pending.evidence[0]
        ? {
            first_evidence_excerpt: pending.evidence[0].excerpt,
            // 证据路径快照可能早于文档移动（#76）：与已确认概念卡同口径，按活文档现路径显示
            first_evidence_path: alignEvidencePathToLiveDoc(
              pending.evidence[0],
              source.documentsById,
            ).relative_path,
          }
        : {}),
      has_drifted_source: hasDriftedSource,
      ...(piiTagged ? { pii_tagged: true } : {}),
      ready_to_confirm: isPendingDraftReadyToConfirm(pending),
      suggested_domain_ids: resolveSuggestedDomainIds(source, pending.evidence, actor),
      // v2.0 M18（R18 / 剧本 21 ②）：候选归属作者 id，供前端联表 org/users 展示「姓名（部门 · 角色）」
      owner_user_id: pending.owner_user_id ?? null,
    };

    entries.push({ domainIds: [DEFAULT_DOMAIN_ID], evidencePaths, card });
  }

  return entries;
}
