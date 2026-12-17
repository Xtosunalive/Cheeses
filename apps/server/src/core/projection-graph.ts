import {
  type Concept,
  type GraphEdge,
  type GraphNode,
  type GraphResponse,
  type Relation,
  isCertifiedValidConcept,
  relationTypeDisplayName,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { ProjectionSource } from "./projection-groups.js";

/**
 * 1-hop graph projection strictly adhering to the No-Fake-Edges Law:
 * ONLY `certified` + `valid` concepts and ONLY explicit relations from `relations.yaml`.
 */
export function graphProjection(
  source: Pick<ProjectionSource, "conceptsById" | "documentsById" | "relationsById">,
  options?: { center_id?: string; relation_type?: string; actor?: ActorFilter },
): GraphResponse {
  const validCertified = new Map<string, Concept>();
  for (const rec of source.conceptsById.values()) {
    if (isCertifiedValidConcept(rec.concept)) {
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
    if (options?.relation_type && rel.relation_type !== options.relation_type) continue;
    if (!validCertified.has(rel.source_id) || !validCertified.has(rel.target_id)) continue;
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
      if (c) nodes.push(toGraphNode(c, id === centerId));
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
