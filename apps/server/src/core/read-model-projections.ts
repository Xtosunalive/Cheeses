import {
  type Concept,
  type ConceptCard,
  type ConceptGroupBy,
  type ConceptStatusFilter,
  DEFAULT_DOMAIN_ID,
  type GraphEdge,
  type GraphNode,
  type GraphResponse,
  type ListConceptsResponse,
  type OntologyFile,
  type PendingConcept,
  type Relation,
  normalizeTerm,
  relationTypeDisplayName,
} from "@cheeses/shared";
import { isPendingDraftReadyToConfirm } from "./command-pending.js";
import { isPendingEvidenceQuarantined } from "./ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import {
  type CardWithMeta,
  type ProjectionSource,
  buildConceptGroups,
  resolveEvidencePaths,
} from "./projection-groups.js";
import type { RuntimeConcept, RuntimeRelation } from "./read-model.js";

/**
 * Pure in-memory projections of the hot read model (concept cards list, 3-way grouping & 1-hop graph).
 * Kept independent of the storage engine so both the maps-mirror and any future
 * read path stay byte-for-byte identical in behavior (ADR-003 swap boundary).
 * Grouping + `jump` resolution live in `projection-groups.ts` (M12, contract 06 §5.5).
 */

function hasAnyExistingEvidenceDoc(
  docs: ProjectionSource["documentsById"],
  evidence: readonly { document_id: string }[],
): boolean {
  return evidence.length === 0 || evidence.some((ev) => docs.has(ev.document_id));
}

export function listPendingConceptsProjection(
  source: Pick<ProjectionSource, "pendingConcepts" | "documentsById">,
  actor?: ActorFilter,
): PendingConcept[] {
  return [...source.pendingConcepts.values()]
    .filter(
      (item) =>
        canActorSeeAuthor(actor, item.owner_user_id) &&
        hasAnyExistingEvidenceDoc(source.documentsById, item.evidence),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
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
  const ignorePaths = ontology.ignore_paths;
  const tagSet = new Set<string>();

  const allEntries: CardWithMeta[] = [];

  for (const rec of source.conceptsById.values()) {
    const c = rec.concept;
    const normalizedTags = new Set(c.tags.map((t) => normalizeTerm(t)));
    const matchedDomainIds = ontology.domains
      .filter((d) => d.match_tags.some((mt) => normalizedTags.has(normalizeTerm(mt))))
      .map((d) => d.id);
    const effectiveDomainIds = [...new Set([...c.domain_ids, ...matchedDomainIds])];
    if (effectiveDomainIds.length === 0) {
      effectiveDomainIds.push(DEFAULT_DOMAIN_ID);
    }
    const matchesDomain = !domainFilter || effectiveDomainIds.includes(domainFilter);
    if (matchesDomain) {
      for (const t of c.tags) {
        tagSet.add(t);
      }
    }

    const relCount = relationsForConcept(source, c.id).length;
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
      },
    });
  }

  for (const pending of source.pendingConcepts.values()) {
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths)) {
      continue;
    }
    if (!hasAnyExistingEvidenceDoc(source.documentsById, pending.evidence)) {
      continue;
    }
    if (!canActorSeeAuthor(filter?.actor, pending.owner_user_id)) {
      continue;
    }
    const hasDriftedSource = pending.evidence.some((ev) => {
      const doc = source.documentsById.get(ev.document_id);
      return doc?.document.status === "drifted";
    });
    const piiTagged = pending.evidence.some(
      (ev) => source.documentsById.get(ev.document_id)?.pii_tagged,
    );
    const evidencePaths = resolveEvidencePaths(source, pending.evidence, filter?.actor);

    allEntries.push({
      domainIds: [DEFAULT_DOMAIN_ID],
      evidencePaths,
      card: {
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
        properties_count: 0,
        relations_count: 0,
        evidence_count: pending.evidence.length,
        evidence_doc_count: evidencePaths.length,
        evidence_paths: evidencePaths,
        ...(pending.evidence[0]
          ? {
              first_evidence_excerpt: pending.evidence[0].excerpt,
              first_evidence_path: pending.evidence[0].relative_path,
            }
          : {}),
        has_drifted_source: hasDriftedSource,
        ...(piiTagged ? { pii_tagged: true } : {}),
        ready_to_confirm: isPendingDraftReadyToConfirm(pending),
      },
    });
  }

  let certifiedCount = 0;
  let pendingCount = 0;
  let invalidCount = 0;
  for (const { card, domainIds } of allEntries) {
    if (domainFilter && !domainIds.includes(domainFilter)) {
      continue;
    }
    if (card.format_status === "invalid") {
      invalidCount++;
    } else if (card.certification === "certified") {
      certifiedCount++;
    } else if (card.certification === "pending") {
      pendingCount++;
    }
  }

  const filtered = allEntries.filter(({ card, domainIds }) => {
    if (status === "pending" && card.certification !== "pending") {
      return false;
    }
    if (
      status === "certified" &&
      (card.certification !== "certified" || card.format_status !== "valid")
    ) {
      return false;
    }
    if (status === "invalid" && card.format_status !== "invalid") {
      return false;
    }
    if (tagFilter && !card.tags.includes(tagFilter)) {
      return false;
    }
    if (domainFilter && !domainIds.includes(domainFilter)) {
      return false;
    }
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
      if (!searchable.includes(query)) {
        return false;
      }
    }
    return true;
  });

  // Sort: invalid first, then by name (stable tie-breaker by id so homonyms keep deterministic order).
  filtered.sort((a, b) => {
    if (a.card.format_status !== b.card.format_status) {
      return a.card.format_status === "invalid" ? -1 : 1;
    }
    return a.card.name.localeCompare(b.card.name) || a.card.id.localeCompare(b.card.id);
  });

  const items = filtered.map((entry) => entry.card);

  return {
    items,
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

function relationsForConcept(source: ProjectionSource, conceptId: string): RuntimeRelation[] {
  const out: RuntimeRelation[] = [];
  for (const rel of source.relationsById.values()) {
    if (rel.source_id === conceptId || rel.target_id === conceptId) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * 1-hop graph projection strictly adhering to the No-Fake-Edges Law:
 * ONLY `certified` + `valid` concepts and ONLY explicit relations from `relations.yaml`.
 * Never synthesizes edges from shared tags, shared properties, or document co-occurrence.
 */
export function graphProjection(
  source: ProjectionSource,
  options?: { center_id?: string; relation_type?: string; actor?: ActorFilter },
): GraphResponse {
  const validCertified = new Map<string, Concept>();
  for (const rec of source.conceptsById.values()) {
    if (rec.concept.certification === "certified" && rec.concept.format_status === "valid") {
      validCertified.set(rec.concept.id, rec.concept);
    }
  }

  const toGraphNode = (c: Concept, isCenter?: boolean): GraphNode => {
    const firstEv = c.evidence[0];
    const runtimeFirstDoc = firstEv ? source.documentsById.get(firstEv.document_id) : undefined;
    const firstEvVisible =
      !options?.actor ||
      !runtimeFirstDoc ||
      canActorSeeAuthor(options.actor, runtimeFirstDoc.document.author_user_id);
    return {
      id: c.id,
      name: c.name,
      aliases: c.aliases,
      summary: c.summary,
      key_points: c.key_points.slice(0, 3),
      properties: c.properties,
      tags: c.tags,
      note_path: c.note_path,
      evidence_count: c.evidence.length,
      ...(firstEv
        ? {
            first_evidence: {
              document_id: firstEv.document_id,
              relative_path: firstEvVisible
                ? (runtimeFirstDoc?.document.relative_path ?? firstEv.relative_path)
                : "",
              ...(runtimeFirstDoc?.document.title
                ? { document_title: runtimeFirstDoc.document.title }
                : {}),
              can_open_source: firstEvVisible,
              locator: firstEv.locator,
              source_exists: runtimeFirstDoc !== undefined,
            },
          }
        : {}),
      ...(isCenter !== undefined ? { is_center: isCenter } : {}),
    };
  };

  const toGraphEdge = (r: Relation): GraphEdge => ({
    id: r.id,
    source_id: r.source_id,
    target_id: r.target_id,
    relation_type: r.relation_type,
    relation_display_name: relationTypeDisplayName(r.relation_type),
    rationale: r.rationale,
  });

  const matchingEdges: Relation[] = [];
  for (const rel of source.relationsById.values()) {
    if (options?.relation_type && rel.relation_type !== options.relation_type) {
      continue;
    }
    if (!validCertified.has(rel.source_id) || !validCertified.has(rel.target_id)) {
      continue;
    }
    matchingEdges.push(rel);
  }

  const centerId = options?.center_id?.trim() || null;
  if (centerId) {
    const centerConcept = validCertified.get(centerId);
    if (!centerConcept) {
      return { center_id: null, nodes: [], edges: [] };
    }

    const incidentEdges = matchingEdges.filter(
      (e) => e.source_id === centerId || e.target_id === centerId,
    );
    const neighborIds = new Set<string>([centerId]);
    for (const edge of incidentEdges) {
      neighborIds.add(edge.source_id);
      neighborIds.add(edge.target_id);
    }

    const nodes: GraphNode[] = [];
    for (const id of neighborIds) {
      const c = validCertified.get(id);
      if (c) {
        nodes.push(toGraphNode(c, id === centerId));
      }
    }
    nodes.sort((a, b) => {
      if (a.is_center) return -1;
      if (b.is_center) return 1;
      return a.name.localeCompare(b.name);
    });

    return {
      center_id: centerId,
      nodes,
      edges: incidentEdges.map(toGraphEdge),
    };
  }

  const nodes = [...validCertified.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => toGraphNode(c));

  return {
    center_id: null,
    nodes,
    edges: matchingEdges.map(toGraphEdge),
  };
}
