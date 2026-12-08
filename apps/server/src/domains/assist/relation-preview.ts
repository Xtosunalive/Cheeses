import {
  CheesesError,
  type Concept,
  type Relation,
  type RelationImpactPreviewQuery,
  type RelationImpactPreviewResponse,
  type RelationPreviewQuery,
  type RelationPreviewResponse,
  acyclicRelationTypeKeys,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  validateRelationTypeForSuggestion,
  wouldCreateAcyclicCycle,
} from "../../core/validator-relations.js";
import { isEligibleConcept } from "./assist-shared.js";

/**
 * v3.0 M23 建图建议写入前 1 跳预览（纯只读派生，0 写副作用，Rule 3 禁导 core/command*）：
 * 评估拟新增边的判环状态、是否已存在、是否允许建议，以及受影响节点度数变化与 1 跳邻接边。
 * v3.1 M25（ADR-104 / VAL-15）扩多跳影响预览 `buildRelationImpactPreview`：端点为合格概念，
 * 边集唯一 `certified + active`，从 source_id 与 target_id 双根无向 BFS（显式 visited 环
 * 截断，max_hops coerce 2–3 缺省 2）；`relation_type` 仅用于排除与拟定对完全同三元组的
 * 既有边，不参与 BFS 语义（合并前沿复用该端点传占位类型合法）。
 */

function buildConfirmedAdjacency(edges: readonly Relation[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const rel of edges) {
    if (!adjacency.has(rel.source_id)) adjacency.set(rel.source_id, new Set());
    if (!adjacency.has(rel.target_id)) adjacency.set(rel.target_id, new Set());
    adjacency.get(rel.source_id)!.add(rel.target_id);
    adjacency.get(rel.target_id)!.add(rel.source_id);
  }
  return adjacency;
}

function existingEdgeToPreviewEdge(concepts: readonly Concept[], rel: Relation) {
  const nameOf = (conceptId: string) =>
    concepts.find((concept) => concept.id === conceptId)?.name ?? conceptId;
  return {
    source_id: rel.source_id,
    source_name: nameOf(rel.source_id),
    target_id: rel.target_id,
    target_name: nameOf(rel.target_id),
    relation_type: rel.relation_type,
    is_new: false,
  };
}

export function buildRelationPreview(
  store: ReadModelStore,
  query: RelationPreviewQuery,
): RelationPreviewResponse {
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  const confirmedEdges = store
    .listRelations()
    .filter((rel) => rel.certification === "certified" && rel.lifecycle === "active");
  const adjacency = buildConfirmedAdjacency(confirmedEdges);
  const degreeOf = (conceptId: string) => adjacency.get(conceptId)?.size ?? 0;

  const source = concepts.find((concept) => concept.id === query.source_id);
  const target = concepts.find((concept) => concept.id === query.target_id);
  if (!source || !target) {
    throw new CheesesError(404, "NOT_FOUND", "预览端点必须指向已存在且有效的已确认概念。");
  }
  const ontology = store.getOntology();
  let relationTypeAllowed = true;
  try {
    validateRelationTypeForSuggestion(query.relation_type, ontology.relation_types);
  } catch (error) {
    // 预览不抛 422：未注册 / ai_candidate=false 仅如实标记 relation_type_allowed=false
    if (error instanceof CheesesError) relationTypeAllowed = false;
    else throw error;
  }
  const candidate = {
    source_id: query.source_id,
    target_id: query.target_id,
    relation_type: query.relation_type,
  };
  const alreadyExists = confirmedEdges.some(
    (rel) =>
      rel.source_id === query.source_id &&
      rel.target_id === query.target_id &&
      rel.relation_type === query.relation_type,
  );
  const wouldCreateCycle = wouldCreateAcyclicCycle(
    confirmedEdges,
    candidate,
    acyclicRelationTypeKeys(ontology.relation_types),
  );

  const sourceNeighbors = adjacency.get(query.source_id) ?? new Set<string>();
  const targetNeighbors = adjacency.get(query.target_id) ?? new Set<string>();
  const affected: RelationPreviewResponse["affected_nodes"] = [
    {
      concept_id: source.id,
      name: source.name,
      role: "source",
      existing_degree: degreeOf(source.id),
      delta_degree: 1,
    },
    {
      concept_id: target.id,
      name: target.name,
      role: source.id === target.id ? "source" : "target",
      existing_degree: degreeOf(target.id),
      delta_degree: 1,
    },
  ];
  const neighborIds = [...new Set([...sourceNeighbors, ...targetNeighbors])].sort();
  for (const neighborId of neighborIds) {
    if (neighborId === source.id || neighborId === target.id) continue;
    const neighbor = concepts.find((concept) => concept.id === neighborId);
    if (!neighbor) continue;
    const inSource = sourceNeighbors.has(neighborId);
    const inTarget = targetNeighbors.has(neighborId);
    affected.push({
      concept_id: neighbor.id,
      name: neighbor.name,
      role:
        inSource && inTarget ? "common_neighbor" : inSource ? "source_neighbor" : "target_neighbor",
      existing_degree: degreeOf(neighborId),
      delta_degree: 0,
    });
  }
  const oneHopEdges = confirmedEdges
    .filter(
      (rel) =>
        rel.source_id === query.source_id ||
        rel.target_id === query.source_id ||
        rel.source_id === query.target_id ||
        rel.target_id === query.target_id,
    )
    .map((rel) => existingEdgeToPreviewEdge(concepts, rel));
  const proposedEdge = {
    source_id: source.id,
    source_name: source.name,
    target_id: target.id,
    target_name: target.name,
    relation_type: query.relation_type,
    is_new: true,
  };
  oneHopEdges.push(proposedEdge);

  const crossDomain =
    source.domain_ids.length > 0 &&
    target.domain_ids.length > 0 &&
    source.domain_ids.every((id) => !target.domain_ids.includes(id));
  const crossAuthor =
    source.created_by_user_id != null &&
    target.created_by_user_id != null &&
    source.created_by_user_id !== target.created_by_user_id;
  return {
    proposed_edge: proposedEdge,
    would_create_cycle: wouldCreateCycle,
    already_exists: alreadyExists,
    relation_type_allowed: relationTypeAllowed,
    affected_nodes: affected,
    one_hop_edges: oneHopEdges,
    cross_author: crossAuthor,
    cross_domain: crossDomain,
    requires_steward_approval: crossAuthor || crossDomain,
  };
}

/**
 * v3.1 M25 多跳影响预览（2–3 跳已确认边只读传播分析，纯只读 0 写副作用）：
 * 双根（source_id / target_id，hop 0 预置 visited）无向 BFS 至 max_hops；`affected_nodes`
 * 仅含 hop ∈ 1..max_hops 的下游节点（排序 hop 升序 + concept_id 升序）；`repointed_relations`
 * 为与任一端点无向相邻的既有已确认边（排除与拟定对完全同 (source,target,type) 的边）；
 * `hop_distribution` 覆盖 1..max_hops 全档（含 0 计数档）；`truncated` 当且仅当第
 * max_hops 层存在仍有未访问邻居的节点。取消无残留：全程零写原语。
 */
export function buildRelationImpactPreview(
  store: ReadModelStore,
  query: RelationImpactPreviewQuery,
): RelationImpactPreviewResponse {
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  // 边集唯一限定 certified + active 已确认边（未确认边绝不参与影响传播分析）。
  const confirmedEdges = store
    .listRelations()
    .filter((rel) => rel.certification === "certified" && rel.lifecycle === "active");
  const source = concepts.find((concept) => concept.id === query.source_id);
  const target = concepts.find((concept) => concept.id === query.target_id);
  if (!source || !target) {
    throw new CheesesError(404, "NOT_FOUND", "预览端点必须指向已存在且有效的已确认概念。");
  }
  const nameOf = (conceptId: string) =>
    concepts.find((concept) => concept.id === conceptId)?.name ?? conceptId;
  const adjacency = buildConfirmedAdjacency(confirmedEdges);
  // 缺省 2 跳（与契约 schema `.default(2)` 同值；直接调用服务门面时未经路由 parse 兜底）
  const maxHops = query.max_hops ?? 2;

  // 双根无向 BFS：hop = 到任一根的最短距离；根预置 visited（环截断，绝不重入）。
  const hopById = new Map<string, number>([
    [source.id, 0],
    [target.id, 0],
  ]);
  const visited = new Set<string>([source.id, target.id]);
  let frontier = [...visited];
  for (let hop = 1; hop <= maxHops && frontier.length > 0; hop++) {
    const nextFrontier: string[] = [];
    for (const nodeId of frontier) {
      for (const neighborId of adjacency.get(nodeId) ?? []) {
        if (visited.has(neighborId)) continue;
        visited.add(neighborId);
        hopById.set(neighborId, hop);
        nextFrontier.push(neighborId);
      }
    }
    nextFrontier.sort((a, b) => a.localeCompare(b));
    frontier = nextFrontier;
  }

  const affectedNodes = [...hopById.entries()]
    .filter(([, hop]) => hop >= 1)
    .map(([conceptId, hop]) => ({ concept_id: conceptId, name: nameOf(conceptId), hop }))
    .sort((a, b) => a.hop - b.hop || a.concept_id.localeCompare(b.concept_id));

  // truncated：仅当第 max_hops 层仍有节点存在未访问邻居（更深层未展开）。
  let truncated = false;
  for (const [nodeId, hop] of hopById) {
    if (hop !== maxHops) continue;
    for (const neighborId of adjacency.get(nodeId) ?? []) {
      if (!visited.has(neighborId)) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  // 重指清单：与任一端点无向相邻的既有已确认边，排除与拟定对完全同三元组的边。
  const isProposedTriple = (rel: Relation) =>
    rel.source_id === query.source_id &&
    rel.target_id === query.target_id &&
    rel.relation_type === query.relation_type;
  const repointedRelations = confirmedEdges
    .filter(
      (rel) =>
        !isProposedTriple(rel) &&
        (rel.source_id === query.source_id ||
          rel.target_id === query.source_id ||
          rel.source_id === query.target_id ||
          rel.target_id === query.target_id),
    )
    .map((rel) => ({
      source_id: rel.source_id,
      source_name: nameOf(rel.source_id),
      target_id: rel.target_id,
      target_name: nameOf(rel.target_id),
      relation_type: rel.relation_type,
    }))
    .sort(
      (a, b) =>
        a.source_id.localeCompare(b.source_id) ||
        a.target_id.localeCompare(b.target_id) ||
        a.relation_type.localeCompare(b.relation_type),
    );

  const hopDistribution = Array.from({ length: maxHops }, (_, i) => {
    const hop = i + 1;
    return { hop, count: affectedNodes.filter((node) => node.hop === hop).length };
  });

  return {
    affected_nodes: affectedNodes,
    repointed_relations: repointedRelations,
    hop_distribution: hopDistribution,
    truncated,
    scanned_at: new Date().toISOString(),
  };
}
