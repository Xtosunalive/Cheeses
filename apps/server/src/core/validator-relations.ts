import {
  CheesesError,
  type Concept,
  type Relation,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import { DirectedGraph } from "graphology";
import { hasCycle } from "graphology-dag";

/**
 * VAL-02, VAL-04, VAL-14 & VAL-15: explicit relation & assist validation
 * (SSOT `ontology/relations.yaml` + `ontology/ontology.yaml`).
 */

/** 纯只读判环辅助（供 VAL-02 与建图建议写入前预览复用，0 写副作用）。 */
export function wouldCreateAcyclicCycle(
  existingRelations: Iterable<Relation>,
  candidate: {
    readonly source_id: string;
    readonly target_id: string;
    readonly relation_type: string;
  },
  acyclicTypeKeys: ReadonlySet<string>,
): boolean {
  if (!acyclicTypeKeys.has(candidate.relation_type)) {
    return false;
  }
  if (candidate.source_id === candidate.target_id) {
    return true;
  }
  const graph = new DirectedGraph();
  const ensureEdge = (src: string, dst: string) => {
    if (!graph.hasNode(src)) graph.addNode(src);
    if (!graph.hasNode(dst)) graph.addNode(dst);
    if (!graph.hasDirectedEdge(src, dst)) graph.addDirectedEdge(src, dst);
  };
  for (const rel of existingRelations) {
    if (acyclicTypeKeys.has(rel.relation_type)) {
      ensureEdge(rel.source_id, rel.target_id);
    }
  }
  ensureEdge(candidate.source_id, candidate.target_id);
  return hasCycle(graph);
}

/**
 * VAL-02 泛化（ADR-049 / 契约 06 §三）：对 `ontology.yaml#relation_types` 中全部
 * `acyclic: true` 的关系类型（`BROADER` 恒强制 true）的子图，用 `graphology-dag`
 * 判自指与成环；非受控类型不参与判环。
 */
export function validateAcyclicRelation(
  existingRelations: Iterable<Relation>,
  candidate: {
    readonly source_id: string;
    readonly target_id: string;
    readonly relation_type: string;
  },
  acyclicTypeKeys: ReadonlySet<string>,
): void {
  if (!acyclicTypeKeys.has(candidate.relation_type)) {
    return;
  }

  if (candidate.source_id === candidate.target_id) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `关系类型 ${candidate.relation_type} 为层级受控类型，不允许概念指向自身。`,
      {
        details: [
          {
            rule: "VAL-02",
            field: "target_id",
            message: `${candidate.relation_type} 关系禁止自指`,
          },
        ],
        remediation: "请选择不同的概念作为目标节点。",
      },
    );
  }

  const graph = new DirectedGraph();
  const ensureEdge = (src: string, dst: string) => {
    if (!graph.hasNode(src)) {
      graph.addNode(src);
    }
    if (!graph.hasNode(dst)) {
      graph.addNode(dst);
    }
    if (!graph.hasDirectedEdge(src, dst)) {
      graph.addDirectedEdge(src, dst);
    }
  };

  for (const rel of existingRelations) {
    if (acyclicTypeKeys.has(rel.relation_type)) {
      ensureEdge(rel.source_id, rel.target_id);
    }
  }
  ensureEdge(candidate.source_id, candidate.target_id);

  if (hasCycle(graph)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `新建 ${candidate.relation_type} 关系会导致层级关系成环，已拦截。`,
      {
        details: [
          {
            rule: "VAL-02",
            field: "relation_type",
            message: `添加 ${candidate.relation_type}(${candidate.source_id} -> ${candidate.target_id}) 会构成有向环`,
          },
        ],
        remediation: "请检查层级关系方向，避免形成循环继承。",
      },
    );
  }
}

/**
 * VAL-04: Relation endpoints must both exist as `certified` + `valid` concepts and must not be identical.
 */
export function validateRelationEndpoints(
  sourceId: string,
  targetId: string,
  relationType: string,
  conceptsById: ReadonlyMap<string, Concept>,
  existingRelations?: Iterable<Relation>,
): void {
  if (sourceId === targetId) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "关系的起点与终点不能为同一个概念（禁止自指）。",
      {
        details: [{ rule: "VAL-04", field: "target_id", message: "禁止自指关系" }],
        remediation: "请选择另一个已确认概念作为终点。",
      },
    );
  }

  const source = conceptsById.get(sourceId);
  if (!source || !isCertifiedValidConcept(source)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "关系起点必须指向已存在且格式正常的已确认（certified）概念。",
      {
        details: [
          {
            rule: "VAL-04",
            field: "source_id",
            message: `起点概念 "${sourceId}" 不存在或尚未确认`,
          },
        ],
        remediation: "请先确认概念并落盘后再建立显式关系。",
      },
    );
  }

  const target = conceptsById.get(targetId);
  if (!target || !isCertifiedValidConcept(target)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "关系终点必须指向已存在且格式正常的已确认（certified）概念。",
      {
        details: [
          {
            rule: "VAL-04",
            field: "target_id",
            message: `终点概念 "${targetId}" 不存在或尚未确认`,
          },
        ],
        remediation: "请先确认概念并落盘后再建立显式关系。",
      },
    );
  }

  if (existingRelations) {
    for (const rel of existingRelations) {
      if (
        rel.source_id === sourceId &&
        rel.target_id === targetId &&
        rel.relation_type === relationType
      ) {
        throw new CheesesError(422, "VALIDATION_ERROR", "相同的显式关系已存在，无需重复创建。", {
          details: [
            {
              rule: "VAL-04",
              field: "relation_type",
              message: `已存在 ${source.name} -[${relationType}]-> ${target.name}`,
            },
          ],
        });
      }
    }
  }
}
