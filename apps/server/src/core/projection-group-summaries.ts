import type {
  ConceptGroupSummariesResponse,
  ConceptGroupSummary,
  Lifecycle,
} from "@cheeses/shared";
import type { ProjectionSource } from "./projection-groups.js";
import { relationsForConcept, resolveConceptEffectiveDomainIds } from "./read-model-projections.js";

/**
 * v3.1 M25（ADR-104 / VAL-15，契约 07 §一）：概念库按类型 / 生命周期分组汇总计数投影。
 * 自 read-model-projections.ts 拆出守单文件 ≤ 400 行红线（AGENTS §3），并由该文件桶导出。
 * 可见集判定与既有概念库视图一致：`conceptsById` 全量计入（含 retired 已认证与 invalid——
 * 生命周期维度本身要求 active 与 retired 两类都参与分组）；pending 候选无类型与生命周期
 * 归属，不进分组汇总（与待处理队列维度解耦）。纯派生 0 I/O。
 */

const UNCATEGORIZED_GROUP_KEY = "uncategorized";
const UNCATEGORIZED_GROUP_LABEL = "未分类";

/** 生命周期分组固定两态与零黑话中文标签（契约 07：禁解释性废话）。 */
const LIFECYCLE_GROUP_LABELS: Record<Lifecycle, string> = {
  active: "启用中",
  retired: "已退役",
};

function accumulateGroup(
  buckets: Map<string, ConceptGroupSummary>,
  key: string,
  label: string,
  relationsCount: number,
  evidenceCount: number,
): void {
  const bucket = buckets.get(key) ?? {
    group_key: key,
    label,
    concept_count: 0,
    relation_count_total: 0,
    evidence_count_total: 0,
  };
  bucket.concept_count += 1;
  bucket.relation_count_total += relationsCount;
  bucket.evidence_count_total += evidenceCount;
  buckets.set(key, bucket);
}

/** 排序后返回只读分组汇总（不复制计数，保持与投影明细同一实例口径）。 */
function sortGroupSummaries(
  items: ConceptGroupSummary[],
  compare: (a: ConceptGroupSummary, b: ConceptGroupSummary) => number,
): ConceptGroupSummary[] {
  return items.sort(compare);
}

/**
 * 按类型分组：已注册 `concept_types[].key/label`（孤儿 type key 读侧容忍、以 key 为组）+
 * 未分类兜底组（`group_key: "uncategorized"`）；按生命周期分组覆盖 `active / retired`。
 * 注册类型按注册序、孤儿类型按组键序、未分类恒殿后；生命周期 `active` 恒先于 `retired`。
 */
export function summarizeConceptGroupCounts(
  source: ProjectionSource,
  domainId?: string,
): ConceptGroupSummariesResponse {
  const ontology = source.getOntology();
  const domainFilter = domainId?.trim() || "";
  const registeredOrder = new Map(ontology.concept_types.map((def, i) => [def.key, i] as const));
  const byType = new Map<string, ConceptGroupSummary>();
  const byLifecycle = new Map<string, ConceptGroupSummary>();

  for (const rec of source.conceptsById.values()) {
    const c = rec.concept;
    if (
      domainFilter &&
      !resolveConceptEffectiveDomainIds(c, ontology.domains).includes(domainFilter)
    ) {
      continue;
    }
    // relation_count / evidence_count 与概念卡片（listConceptsProjection）同字段同口径聚合
    const relationsCount = relationsForConcept(source, c.id).length;
    const typeKey = c.type?.trim() ?? "";
    if (typeKey === "") {
      accumulateGroup(
        byType,
        UNCATEGORIZED_GROUP_KEY,
        UNCATEGORIZED_GROUP_LABEL,
        relationsCount,
        c.evidence.length,
      );
    } else {
      const def = ontology.concept_types.find((d) => d.key === typeKey);
      accumulateGroup(byType, typeKey, def?.label ?? typeKey, relationsCount, c.evidence.length);
    }
    accumulateGroup(
      byLifecycle,
      c.lifecycle,
      LIFECYCLE_GROUP_LABELS[c.lifecycle],
      relationsCount,
      c.evidence.length,
    );
  }

  return {
    by_type: sortGroupSummaries([...byType.values()], (a, b) => {
      const orderA = registeredOrder.get(a.group_key);
      const orderB = registeredOrder.get(b.group_key);
      if (orderA !== undefined || orderB !== undefined) {
        return (orderA ?? Number.MAX_SAFE_INTEGER) - (orderB ?? Number.MAX_SAFE_INTEGER);
      }
      if (a.group_key === UNCATEGORIZED_GROUP_KEY) return 1;
      if (b.group_key === UNCATEGORIZED_GROUP_KEY) return -1;
      return a.label.localeCompare(b.label, "zh-CN") || a.group_key.localeCompare(b.group_key);
    }),
    by_lifecycle: sortGroupSummaries([...byLifecycle.values()], (a, b) =>
      a.group_key.localeCompare(b.group_key),
    ),
    scanned_at: new Date().toISOString(),
  };
}
