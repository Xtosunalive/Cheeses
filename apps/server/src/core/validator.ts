import {
  CheesesError,
  type Concept,
  type ConceptProperties,
  type Evidence,
  MAX_KEY_POINTS,
  MAX_SUMMARY_LENGTH,
  MIN_KEY_POINTS,
  RESERVED_CONCEPT_KEY_SET,
  type Relation,
  type RelationType,
  SPEC_VERSION,
  normalizeTerm,
} from "@cheeses/shared";
import { DirectedGraph } from "graphology";
import { hasCycle } from "graphology-dag";

/**
 * Validates `spec_version === "1.0"`.
 */
export function validateSpecVersion(version: unknown, file?: string): void {
  if (version !== SPEC_VERSION) {
    throw new CheesesError(
      422,
      "UNSUPPORTED_SPEC_VERSION",
      `不支持的规范版本 "${String(version)}"（仅支持 "${SPEC_VERSION}"）。`,
      {
        details: [
          {
            ...(file ? { file } : {}),
            field: "spec_version",
            message: `spec_version 必须为 "${SPEC_VERSION}"`,
          },
        ],
      },
    );
  }
}

/**
 * VAL-01: Certified concept names must be unique within the same domain
 * (ignoring leading/trailing spaces and canonical casing/NFKC).
 */
export function validateUniqueConceptNameInDomain(
  candidateName: string,
  domainIds: readonly string[],
  existingConcepts: Iterable<Concept>,
  excludeConceptId?: string,
): void {
  const normalizedCandidate = normalizeTerm(candidateName);
  if (!normalizedCandidate) {
    throw new CheesesError(422, "VALIDATION_ERROR", "概念名称不能为空。", {
      details: [{ rule: "VAL-01", field: "name", message: "概念名称不能为空" }],
    });
  }

  const targetDomains = new Set(domainIds);
  for (const existing of existingConcepts) {
    if (excludeConceptId && existing.id === excludeConceptId) {
      continue;
    }
    if (existing.certification !== "certified" || existing.format_status !== "valid") {
      continue;
    }
    const sharesDomain = existing.domain_ids.some((did) => targetDomains.has(did));
    if (!sharesDomain) {
      continue;
    }
    if (normalizeTerm(existing.name) === normalizedCandidate) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `已存在同名已确认概念「${existing.name}」，请修改名称补充区分后缀，或直接关联已有概念。`,
        {
          details: [
            {
              rule: "VAL-01",
              field: "name",
              file: existing.note_path,
              message: `概念名「${candidateName.trim()}」与既有概念冲突`,
            },
          ],
          remediation:
            "请为新概念补充区分后缀（例如「概念名（领域或视角）」），或直接编辑/关联已有概念。",
        },
      );
    }
  }
}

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
 * VAL-03 (Concept): `summary` (1..140 chars) and `key_points` (1..5 non-empty items) are required
 * when confirming or saving a certified concept. Pending confirmation also requires evidence.
 */
export function validateConceptKnowledgeGranularity(input: {
  readonly summary: string;
  readonly key_points: readonly string[];
  readonly requireEvidence?: boolean;
  readonly evidence?: readonly Evidence[];
}): void {
  const trimmedSummary = input.summary.trim();
  if (trimmedSummary.length === 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "确认或保存概念时，一句话简介（summary）必填。",
      {
        details: [{ rule: "VAL-03", field: "summary", message: "summary 不能为空" }],
        remediation: "请填写不超过 140 字的一句话简介。",
      },
    );
  }
  if (Array.from(trimmedSummary).length > MAX_SUMMARY_LENGTH) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `一句话简介不能超过 ${MAX_SUMMARY_LENGTH} 字。`,
      {
        details: [
          {
            rule: "VAL-03",
            field: "summary",
            message: `当前长度 ${Array.from(trimmedSummary).length} 超过上限 ${MAX_SUMMARY_LENGTH}`,
          },
        ],
      },
    );
  }

  const validPoints = input.key_points.map((p) => p.trim()).filter((p) => p.length > 0);
  if (validPoints.length < MIN_KEY_POINTS || validPoints.length !== input.key_points.length) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `确认或保存概念时，至少需要填写 ${MIN_KEY_POINTS} 条非空要点（## 要点）。`,
      {
        details: [
          {
            rule: "VAL-03",
            field: "key_points",
            message: "key_points 至少包含 1 条非空内容",
          },
        ],
        remediation: "请补充至少 1 条核心要点后保存。",
      },
    );
  }
  if (validPoints.length > MAX_KEY_POINTS) {
    throw new CheesesError(422, "VALIDATION_ERROR", `要点数量不能超过 ${MAX_KEY_POINTS} 条。`, {
      details: [
        {
          rule: "VAL-03",
          field: "key_points",
          message: `key_points 最多允许 ${MAX_KEY_POINTS} 条`,
        },
      ],
    });
  }

  if (input.requireEvidence && (!input.evidence || input.evidence.length === 0)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "双链待确认候选必须携带至少 1 条来源证据（evidence[]）。",
      {
        details: [
          {
            rule: "VAL-03",
            field: "evidence",
            message: "待确认候选缺少来源证据",
          },
        ],
      },
    );
  }
}

/**
 * VAL-03 (Relation): `rationale` is mandatory for every explicit relation.
 */
export function validateRelationRationale(rationale: string): void {
  if (rationale.trim().length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "新建关系时成立依据（rationale）必填。", {
      details: [{ rule: "VAL-03", field: "rationale", message: "rationale 不能为空" }],
      remediation: "请简述两个概念之间存在该关系的理由。",
    });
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

/**
 * VAL-05: Free property keys must be non-empty, unique (after trimming),
 * must not hijack system reserved keys, and values must be scalars.
 */
export function validateProperties(properties: ConceptProperties, file?: string): void {
  const seenKeys = new Set<string>();
  for (const [rawKey, value] of Object.entries(properties)) {
    const trimmedKey = rawKey.trim();
    if (trimmedKey.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "自由属性键名不能为空。", {
        details: [
          {
            rule: "VAL-05",
            ...(file ? { file } : {}),
            field: "properties",
            message: "属性键名不能为空白字符串",
          },
        ],
      });
    }

    const lowered = trimmedKey.toLowerCase();
    if (RESERVED_CONCEPT_KEY_SET.has(lowered)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `自由属性键名 "${trimmedKey}" 劫持了系统保留键，已拦截。`,
        {
          details: [
            {
              rule: "VAL-05",
              ...(file ? { file } : {}),
              field: `properties.${trimmedKey}`,
              message: `"${trimmedKey}" 为系统保留字段，禁止用作自由属性`,
            },
          ],
          remediation: "请更换为非保留的自定义属性名称。",
        },
      );
    }

    if (seenKeys.has(lowered)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `自由属性存在重复键 "${trimmedKey}"。`, {
        details: [
          {
            rule: "VAL-05",
            ...(file ? { file } : {}),
            field: `properties.${trimmedKey}`,
            message: `属性键 "${trimmedKey}" 重复`,
          },
        ],
      });
    }
    seenKeys.add(lowered);

    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `自由属性 "${trimmedKey}" 的值必须为标量（字符串、数字或布尔值）。`,
        {
          details: [
            {
              rule: "VAL-05",
              ...(file ? { file } : {}),
              field: `properties.${trimmedKey}`,
              message: "属性值不支持嵌套对象或数组",
            },
          ],
        },
      );
    }
  }
}
