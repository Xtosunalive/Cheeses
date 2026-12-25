import {
  type Concept,
  type ConceptGroupBy,
  type ConceptStatusFilter,
  DEFAULT_DOMAIN_ID,
  type ListConceptsResponse,
  type PendingConcept,
  isCertifiedValidConcept,
  normalizeTerm,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import {
  type CardWithMeta,
  type ProjectionSource,
  buildConceptGroups,
  resolveEvidencePaths,
} from "./projection-groups.js";
import { buildPendingEntries, hasAnyExistingEvidenceDoc } from "./projection-pending-cards.js";
import type { RuntimeRelation } from "./read-model.js";
import { createVisibleDocShortNamePredicate } from "./visible-doc-link-filter.js";

export function listPendingConceptsProjection(
  source: Pick<ProjectionSource, "pendingConcepts" | "documentsById"> &
    Partial<Pick<ProjectionSource, "getOntology">>,
  actor?: ActorFilter,
): PendingConcept[] {
  const isVisibleDocShortName = createVisibleDocShortNamePredicate(
    source.documentsById,
    source.getOntology?.().ignore_paths ?? [],
    actor,
  );
  return [...source.pendingConcepts.values()]
    .filter(
      (item) =>
        canActorSeeAuthor(actor, item.owner_user_id) &&
        hasAnyExistingEvidenceDoc(source.documentsById, item.evidence) &&
        !((item.origin ?? "wikilink") === "wikilink" && isVisibleDocShortName(item.name)),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 概念有效域成员（唯一口径，v3.0 #55 复测纠偏）：显式 `domain_ids` ∪ 域 `match_tags`
 * 标签命中域（归一化比对），与知识域树 / 概念列表的域过滤完全同源；全空回挂默认域。
 */
export function resolveConceptEffectiveDomainIds(
  concept: Pick<Concept, "domain_ids" | "tags">,
  domains: readonly { readonly id: string; readonly match_tags: readonly string[] }[],
): string[] {
  const normalizedTags = new Set(concept.tags.map((t) => normalizeTerm(t)));
  const matchedDomainIds = domains
    .filter((d) => d.match_tags.some((mt) => normalizedTags.has(normalizeTerm(mt))))
    .map((d) => d.id);
  const effectiveDomainIds = [...new Set([...concept.domain_ids, ...matchedDomainIds])];
  if (effectiveDomainIds.length === 0) {
    effectiveDomainIds.push(DEFAULT_DOMAIN_ID);
  }
  return effectiveDomainIds;
}

function relationsForConcept(
  source: Pick<ProjectionSource, "relationsById">,
  conceptId: string,
): RuntimeRelation[] {
  const out: RuntimeRelation[] = [];
  for (const rel of source.relationsById.values()) {
    if (rel.source_id === conceptId || rel.target_id === conceptId) {
      out.push(rel);
    }
  }
  return out;
}

export function listConceptsProjection(
  source: ProjectionSource,
  filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    domain_id?: string;
    group_by?: ConceptGroupBy;
    q?: string;
    actor?: ActorFilter;
  },
): ListConceptsResponse {
  const status = filter?.status ?? "all";
  const tagFilter = filter?.tag?.trim() || "";
  const domainFilter = filter?.domain_id?.trim() || "";
  const groupBy = filter?.group_by ?? "domain";
  const query = filter?.q ? normalizeTerm(filter.q) : "";

  const ontology = source.getOntology();
  const tagSet = new Set<string>();
  const allEntries: CardWithMeta[] = [];

  for (const rec of source.conceptsById.values()) {
    const c = rec.concept;
    const effectiveDomainIds = resolveConceptEffectiveDomainIds(c, ontology.domains);
    const matchesDomain = !domainFilter || effectiveDomainIds.includes(domainFilter);
    if (matchesDomain) {
      for (const t of c.tags) {
        tagSet.add(t);
      }
    }

    const relCount = relationsForConcept(source, c.id).length;
    const updatedAt = source.conceptUpdatedAtOf?.(c.id);
    const hasDriftedSource = c.evidence.some((ev) => {
      const doc = source.documentsById.get(ev.document_id);
      return doc?.document.status === "drifted";
    });
    const piiTagged = c.evidence.some((ev) => source.documentsById.get(ev.document_id)?.pii_tagged);
    const evidencePaths = resolveEvidencePaths(source, c.evidence, filter?.actor);
    const firstEvDoc = c.evidence[0]
      ? source.documentsById.get(c.evidence[0].document_id)
      : undefined;
    const firstEvVisible =
      !filter?.actor ||
      !firstEvDoc ||
      canActorSeeAuthor(filter.actor, firstEvDoc.document.author_user_id);

    allEntries.push({
      domainIds: effectiveDomainIds,
      evidencePaths,
      card: {
        id: c.id,
        domain_ids: c.domain_ids,
        name: c.name,
        aliases: c.aliases,
        summary: c.summary,
        key_points_preview: c.key_points.slice(0, 3),
        tags: c.tags,
        certification: c.certification,
        format_status: c.format_status,
        ...(rec.format_error ? { format_error: rec.format_error } : {}),
        note_path: c.note_path,
        ...(c.type ? { type: c.type } : {}),
        lifecycle: c.lifecycle,
        ...(updatedAt ? { updated_at: updatedAt } : {}),
        properties_count: Object.keys(c.properties).length,
        relations_count: relCount,
        evidence_count: c.evidence.length,
        evidence_doc_count: new Set(c.evidence.map((ev) => ev.document_id)).size,
        evidence_paths: evidencePaths,
        ...(c.evidence[0]
          ? {
              first_evidence_excerpt: c.evidence[0].excerpt,
              first_evidence_path: firstEvVisible
                ? (firstEvDoc?.document.relative_path ?? c.evidence[0].relative_path)
                : "",
            }
          : {}),
        has_drifted_source: hasDriftedSource,
        ...(piiTagged ? { pii_tagged: true } : {}),
        owner_user_id: c.created_by_user_id ?? null,
      },
    });
  }

  allEntries.push(...buildPendingEntries(source, filter?.actor));

  let certifiedCount = 0;
  let pendingCount = 0;
  let invalidCount = 0;
  for (const { card, domainIds } of allEntries) {
    if (domainFilter && !domainIds.includes(domainFilter)) continue;
    if (card.format_status === "invalid") invalidCount++;
    else if (card.certification === "certified") certifiedCount++;
    else if (card.certification === "pending") pendingCount++;
  }

  const filtered = allEntries.filter(({ card, domainIds }) => {
    if (status === "pending" && card.certification !== "pending") return false;
    if (status === "certified" && !isCertifiedValidConcept(card)) return false;
    if (status === "invalid" && card.format_status !== "invalid") return false;
    if (tagFilter && !card.tags.includes(tagFilter)) return false;
    if (domainFilter && !domainIds.includes(domainFilter)) return false;
    if (query) {
      const searchable = normalizeTerm(
        [
          card.name,
          ...card.aliases,
          card.summary,
          ...card.key_points_preview,
          ...card.tags,
          card.first_evidence_excerpt ?? "",
        ].join(" "),
      );
      if (!searchable.includes(query)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (a.card.format_status !== b.card.format_status) {
      return a.card.format_status === "invalid" ? -1 : 1;
    }
    return a.card.name.localeCompare(b.card.name) || a.card.id.localeCompare(b.card.id);
  });

  return {
    items: filtered.map((entry) => entry.card),
    groups: buildConceptGroups(source, filtered, groupBy, filter?.actor),
    counts: {
      all: certifiedCount + pendingCount + invalidCount,
      pending: pendingCount,
      certified: certifiedCount,
      invalid: invalidCount,
    },
    tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
  };
}
