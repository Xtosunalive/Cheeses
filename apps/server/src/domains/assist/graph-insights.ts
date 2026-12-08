import type {
  FarClusterHint,
  FarClusterHintsResponse,
  GraphComponentsResponse,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import { isEligibleConcept } from "./assist-shared.js";
import { buildComponents } from "./cleanup-scanner.js";

/**
 * v3.1 M25 图谱只读洞察（ADR-104 / VAL-15，契约 07 §一；自 cleanup-scanner.ts 拆出守
 * 单文件 ≤ 400 行红线，AGENTS §3——与 VAL-13 validator-concept-types 拆分同一惯例）：
 * - `scanGraphComponents`：复用 cleanup-scanner 同源无向连通分量口径（概念 certified +
 *   valid + active、边 certified + active），按 size 降序 + 最小 concept_id 升序排序，
 *   `component_id` 1 起序号，最大分量 `is_largest`（并列取排序首个）；
 * - `scanFarClusterHints`：仅最大分量内逐点 BFS 求无向最短路径，`shortest_path_hops >
 *   threshold_hops`（缺省 4，恒 ≥ 5）才产出提示；不断言应连、不产出建议关系类型、
 *   与 v4.0 问答消费缺口零混用。
 * 纯只读派生：0 写副作用、0 I/O、零模型调用（Rule 3）。
 */

/** 远簇提示输出上限（`total` 为截断前全量）。 */
export const FAR_CLUSTER_HINT_CAP = 50;

/** 分量统一排序口径：size 降序，并列取最小 concept_id 升序（members 已按 id 升序）。 */
function sortedComponents(store: ReadModelStore): ReturnType<typeof buildComponents> {
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  const edges = store
    .listRelations()
    .filter((rel) => rel.certification === "certified" && rel.lifecycle === "active");
  return buildComponents(
    concepts.map((concept) => concept.id),
    edges,
  ).sort(
    (a, b) => b.members.length - a.members.length || a.members[0]!.localeCompare(b.members[0]!),
  );
}

/** `GET /api/assist/graph/components`：独立分量只读投影（component_id 1 起序号）。 */
export function scanGraphComponents(store: ReadModelStore): GraphComponentsResponse {
  const componentList = sortedComponents(store);
  return {
    components: componentList.map((component, index) => ({
      component_id: index + 1,
      size: component.members.length,
      concept_ids: [...component.members],
      is_largest: index === 0,
    })),
    component_count: componentList.length,
    largest_size: componentList[0]?.members.length ?? 0,
    scanned_at: new Date().toISOString(),
  };
}

/**
 * `GET /api/assist/graph/far-cluster-hints`：最大分量内跨簇远距离弱连接纯只读提示。
 * 输出按 (hops 降序, left_id, right_id) 确定性排序；`cap` 截断仅作用于 `items`，
 * `total` 恒为截断前全量对数。
 */
export function scanFarClusterHints(
  store: ReadModelStore,
  thresholdHops = 4,
  cap = FAR_CLUSTER_HINT_CAP,
): FarClusterHintsResponse {
  const componentList = sortedComponents(store);
  const largest = componentList[0];
  if (!largest) {
    return {
      items: [],
      total: 0,
      threshold_hops: thresholdHops,
      scanned_at: new Date().toISOString(),
    };
  }
  const nameById = new Map(
    [...store.conceptsById.values()].map((record) => [record.concept.id, record.concept.name]),
  );
  const nameOf = (conceptId: string) => nameById.get(conceptId) ?? conceptId;
  // 最大分量内无向邻接（仅复用同源边口径，分量成员本身已由 buildComponents 按两端合格过滤）
  const memberSet = new Set(largest.members);
  const adjacency = new Map<string, string[]>();
  for (const rel of store.listRelations()) {
    if (rel.certification !== "certified" || rel.lifecycle !== "active") continue;
    if (!memberSet.has(rel.source_id) || !memberSet.has(rel.target_id)) continue;
    const sourceList = adjacency.get(rel.source_id);
    if (sourceList) sourceList.push(rel.target_id);
    else adjacency.set(rel.source_id, [rel.target_id]);
    const targetList = adjacency.get(rel.target_id);
    if (targetList) targetList.push(rel.source_id);
    else adjacency.set(rel.target_id, [rel.source_id]);
  }

  // 逐点 BFS：members 已按 id 升序，仅记 left 序 < right 序的对避免重复枚举
  const hints: FarClusterHint[] = [];
  const members = largest.members;
  for (let i = 0; i < members.length; i++) {
    const leftId = members[i]!;
    const dist = new Map<string, number>([[leftId, 0]]);
    let frontier = [leftId];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const nodeId of frontier) {
        const depth = dist.get(nodeId)!;
        for (const neighborId of adjacency.get(nodeId) ?? []) {
          if (dist.has(neighborId)) continue;
          dist.set(neighborId, depth + 1);
          next.push(neighborId);
        }
      }
      frontier = next;
    }
    for (let j = i + 1; j < members.length; j++) {
      const rightId = members[j]!;
      const hops = dist.get(rightId);
      if (hops === undefined || hops <= thresholdHops) continue;
      hints.push({
        left_concept_id: leftId,
        left_name: nameOf(leftId),
        right_concept_id: rightId,
        right_name: nameOf(rightId),
        shortest_path_hops: hops,
      });
    }
  }

  hints.sort(
    (a, b) =>
      b.shortest_path_hops - a.shortest_path_hops ||
      a.left_concept_id.localeCompare(b.left_concept_id) ||
      a.right_concept_id.localeCompare(b.right_concept_id),
  );
  return {
    items: hints.slice(0, cap),
    total: hints.length,
    threshold_hops: thresholdHops,
    scanned_at: new Date().toISOString(),
  };
}
