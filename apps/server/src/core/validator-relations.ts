import { CheesesError, type Concept, type Relation, type RelationType } from "@cheeses/shared";
import { DirectedGraph } from "graphology";
import { hasCycle } from "graphology-dag";

/**
 * VAL-02 & VAL-04: explicit relation validation (SSOT `ontology/relations.yaml`).
 */

/**
 * VAL-02: `BROADER` relations must form a strict DAG (no self-loops and no cycles),
 * validated via `graphology` + `graphology-dag` (`hasCycle`).
 */
export function validateBroaderAcyclic(
  existingRelations: Iterable<Relation>,
  candidate: {
    readonly source_id: string;
    readonly target_id: string;
    readonly relation_type: RelationType;
  },
): void {
  if (candidate.relation_type !== "BROADER") {
    return;
  }

  if (candidate.source_id === candidate.target_id) {
    throw new CheesesError(422, "VALIDATION_ERROR", "BROADER 上下位关系不允许概念指向自身。", {
      details: [
        {
          rule: "VAL-02",
          field: "target_id",
          message: "BROADER 关系禁止自指",
        },
      ],
      remediation: "请选择不同的上位概念作为目标节点。",
    });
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
    if (rel.relation_type === "BROADER") {
      ensureEdge(rel.source_id, rel.target_id);
    }
  }
  ensureEdge(candidate.source_id, candidate.target_id);

  if (hasCycle(graph)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "新建 BROADER 关系会导致上下位层级成环，已拦截。",
      {
        details: [
          {
            rule: "VAL-02",
            field: "relation_type",
            message: `添加 BROADER(${candidate.source_id} -> ${candidate.target_id}) 会构成有向环`,
          },
        ],
        remediation: "请检查上下位关系方向，避免形成循环继承。",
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
  relationType: RelationType,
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
  if (!source || source.certification !== "certified" || source.format_status !== "valid") {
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
  if (!target || target.certification !== "certified" || target.format_status !== "valid") {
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
