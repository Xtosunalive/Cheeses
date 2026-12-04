import {
  type Concept,
  type ConceptCard,
  type ConceptGroup,
  type ConceptGroupBy,
  type ConceptStatusFilter,
  type Evidence,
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
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";

/**
 * Pure in-memory projections of the hot read model (concept cards list, 4-way grouping & 1-hop graph).
 * Kept independent of the storage engine so both the maps-mirror and any future
 * read path stay byte-for-byte identical in behavior (ADR-003 swap boundary).
 */

export interface ProjectionSource {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly relationsById: Map<string, RuntimeRelation>;
  getOntology(): OntologyFile;
}

const STANDALONE_GROUP_KEY = "__standalone__";
const STANDALONE_GROUP_LABEL = "独立概念（无来源文档）";
const ROOT_DIR_KEY = "__root__";
const ROOT_DIR_LABEL = "根目录";
const PENDING_DOMAIN_KEY = "__pending_domain__";
const PENDING_DOMAIN_LABEL = "待确认候选（未归域）";

function parentDirOf(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? "" : normalized.slice(0, idx);
}

interface CardWithMeta {
  readonly card: ConceptCard;
  readonly domainIds: readonly string[];
  readonly evidencePaths: readonly string[];
}

function resolveEvidencePaths(source: ProjectionSource, evidence: readonly Evidence[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const ev of evidence) {
    const livePath = source.documentsById.get(ev.document_id)?.document.relative_path;
    const relPath = (livePath ?? ev.relative_path).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    paths.push(relPath);
  }
  return paths;
}

function buildConceptGroups(
  source: ProjectionSource,
  entries: readonly CardWithMeta[],
  groupBy: Exclude<ConceptGroupBy, "flat">,
): ConceptGroup[] {
  if (entries.length === 0) {
    return [];
  }

  const buckets = new Map<string, { label: string; items: ConceptCard[]; order: number }>();

  const pushToBucket = (key: string, label: string, card: ConceptCard, order = 0) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { label, items: [], order };
      buckets.set(key, bucket);
    }
    bucket.items.push(card);
  };

  if (groupBy === "domain") {
    const domains = source.getOntology().domains;
    const domainMeta = new Map<string, { name: string; order: number }>();
    domains.forEach((dom, index) => {
      domainMeta.set(dom.id, { name: dom.name, order: index });
    });

    for (const entry of entries) {
      if (entry.card.certification === "pending") {
        pushToBucket(PENDING_DOMAIN_KEY, PENDING_DOMAIN_LABEL, entry.card, 10_000);
        continue;
      }
      const domIds = entry.domainIds.length > 0 ? entry.domainIds : [domains[0]?.id ?? "default"];
      const seenDom = new Set<string>();
      for (const did of domIds) {
        if (seenDom.has(did)) continue;
        seenDom.add(did);
        const meta = domainMeta.get(did);
        pushToBucket(did, meta?.name ?? did, entry.card, meta?.order ?? 5_000);
      }
    }
  } else if (groupBy === "dir") {
    for (const entry of entries) {
      if (entry.evidencePaths.length === 0) {
        pushToBucket(STANDALONE_GROUP_KEY, STANDALONE_GROUP_LABEL, entry.card, 10_000);
        continue;
      }
      const seenDir = new Set<string>();
      for (const relPath of entry.evidencePaths) {
        const dir = parentDirOf(relPath);
        const key = dir === "" ? ROOT_DIR_KEY : dir;
        if (seenDir.has(key)) continue;
        seenDir.add(key);
        pushToBucket(key, dir === "" ? ROOT_DIR_LABEL : `${dir}/`, entry.card, dir === "" ? -1 : 0);
      }
    }
  } else {
    // groupBy === "file"
    for (const entry of entries) {
      if (entry.evidencePaths.length === 0) {
        pushToBucket(STANDALONE_GROUP_KEY, STANDALONE_GROUP_LABEL, entry.card, 10_000);
        continue;
      }
      for (const relPath of entry.evidencePaths) {
        pushToBucket(relPath, relPath, entry.card, 0);
      }
    }
  }

  return [...buckets.entries()]
    .sort(([keyA, a], [keyB, b]) => {
      if (a.order !== b.order) {
        return a.order - b.order;
      }
      return a.label.localeCompare(b.label, "zh-CN") || keyA.localeCompare(keyB);
    })
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      count: bucket.items.length,
      items: bucket.items,
    }));
}

export function listConceptsProjection(
  source: ProjectionSource,
  filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    domain_id?: string;
    group_by?: ConceptGroupBy;
    q?: string;
  },
): ListConceptsResponse {
  const status = filter?.status ?? "all";
  const tagFilter = filter?.tag?.trim() || "";
  const domainFilter = filter?.domain_id?.trim() || "";
  const groupBy = filter?.group_by ?? "flat";
  const query = filter?.q ? normalizeTerm(filter.q) : "";

  let certifiedCount = 0;
  let invalidCount = 0;
  const pendingCount = source.pendingConcepts.size;
  const tagSet = new Set<string>();

  const allEntries: CardWithMeta[] = [];

  for (const rec of source.conceptsById.values()) {
    const c = rec.concept;
    if (c.format_status === "invalid") {
      invalidCount++;
    } else if (c.certification === "certified") {
      certifiedCount++;
    }

    for (const t of c.tags) {
      tagSet.add(t);
    }

    const relCount = relationsForConcept(source, c.id).length;
    const hasDriftedSource = c.evidence.some((ev) => {
      const doc = source.documentsById.get(ev.document_id);
      return doc?.document.status === "drifted";
    });
    const piiTagged = c.evidence.some((ev) => source.documentsById.get(ev.document_id)?.pii_tagged);
    const evidencePaths = resolveEvidencePaths(source, c.evidence);

    allEntries.push({
      domainIds: c.domain_ids,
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
        evidence_doc_count: evidencePaths.length,
        ...(c.evidence[0]
          ? {
              first_evidence_excerpt: c.evidence[0].excerpt,
              first_evidence_path:
                source.documentsById.get(c.evidence[0].document_id)?.document.relative_path ??
                c.evidence[0].relative_path,
            }
          : {}),
        has_drifted_source: hasDriftedSource,
        ...(piiTagged ? { pii_tagged: true } : {}),
      },
    });
  }

  for (const pending of source.pendingConcepts.values()) {
    const hasDriftedSource = pending.evidence.some((ev) => {
      const doc = source.documentsById.get(ev.document_id);
      return doc?.document.status === "drifted";
    });
    const piiTagged = pending.evidence.some(
      (ev) => source.documentsById.get(ev.document_id)?.pii_tagged,
    );
    const evidencePaths = resolveEvidencePaths(source, pending.evidence);

    allEntries.push({
      domainIds: [],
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
        ...(pending.evidence[0]
          ? {
              first_evidence_excerpt: pending.evidence[0].excerpt,
              first_evidence_path: pending.evidence[0].relative_path,
            }
          : {}),
        has_drifted_source: hasDriftedSource,
        ...(piiTagged ? { pii_tagged: true } : {}),
      },
    });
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
  const groups = groupBy === "flat" ? undefined : buildConceptGroups(source, filtered, groupBy);

  return {
    items,
    ...(groups ? { groups } : {}),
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
  options?: { center_id?: string; relation_type?: string },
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
              relative_path: runtimeFirstDoc?.document.relative_path ?? firstEv.relative_path,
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
