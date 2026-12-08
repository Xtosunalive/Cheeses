import {
  type Concept,
  ConceptGroupSummariesResponseSchema,
  DEFAULT_DOMAIN_ID,
  type OntologyFile,
  type Relation,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createDefaultOntologyFile } from "../../src/core/loader-truth.js";
import type { ProjectionSource } from "../../src/core/projection-groups.js";
import {
  listConceptsProjection,
  summarizeConceptGroupCounts,
} from "../../src/core/read-model-projections.js";

/**
 * v3.1 M25 概念库分组汇总计数投影镜像测试（ADR-104 / VAL-15，契约 07 §一）：
 * 按类型（注册类型 label + 未分类兜底组 + 孤儿 type 容忍）与按生命周期（启用中/已退役）
 * 分组的 concept_count / relation_count_total / evidence_count_total 与概念投影明细一致；
 * 可选 domainId 过滤与既有概念库域判定（resolveConceptEffectiveDomainIds）同源。
 */

interface ConceptSeed {
  readonly type?: string;
  readonly lifecycle?: "active" | "retired";
  readonly evidenceCount?: number;
  readonly tags?: string[];
  readonly domainIds?: string[];
}

function makeConcept(id: string, seed: ConceptSeed = {}): Concept {
  return {
    id,
    domain_ids: seed.domainIds ?? [DEFAULT_DOMAIN_ID],
    name: `概念-${id}`,
    aliases: [],
    summary: `${id} 的简介`,
    key_points: [],
    properties: {},
    tags: seed.tags ?? [],
    ...(seed.type ? { type: seed.type } : {}),
    evidence: Array.from({ length: seed.evidenceCount ?? 0 }, (_, i) => ({
      document_id: `doc-${id}-${i}`,
      relative_path: `notes/${id}-${i}.md`,
      content_hash: `hash-${id}-${i}`,
      locator: `L${i + 1}`,
      excerpt: `${id} 摘录 ${i}`,
    })),
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${id}.md`,
    lifecycle: seed.lifecycle ?? "active",
    ontology_version: 1,
  };
}

function makeRelation(id: string, sourceId: string, targetId: string): Relation {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    relation_type: "RELATED_TO",
    rationale: "测试成立依据",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
  };
}

function makeSource(
  ontology: OntologyFile,
  concepts: Concept[],
  relations: Relation[],
): ProjectionSource {
  return {
    documentsById: new Map(),
    conceptsById: new Map(
      concepts.map((c) => [
        c.id,
        { concept: c, file_sha256: "sha", free_body_markdown: "", has_key_points_heading: true },
      ]),
    ),
    pendingConcepts: new Map(),
    relationsById: new Map(relations.map((r) => [r.id, r])),
    getOntology: () => ontology,
  };
}

function buildFixtureOntology(): OntologyFile {
  const base = createDefaultOntologyFile();
  return {
    ...base,
    concept_types: [
      { key: "method", label: "方法论", suggested_property_keys: [] },
      { key: "tool", label: "工具", suggested_property_keys: [] },
    ],
    domains: [
      ...base.domains,
      {
        id: "d-custom",
        name: "定制域",
        description: "测试用知识域",
        color: "teal",
        match_tags: ["tagX"],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
      },
    ],
  };
}

/**
 * c1 method 启用 证据2 关系2（r1/r2）｜c2 method 启用 证据1 关系1（r1）＋tagX 命中 d-custom
 * c3 tool 已退役 证据3 关系1（r2）｜c4 未分类 启用 证据1｜c5 未分类 已退役 证据2｜c6 孤儿 type 启用
 */
const CONCEPTS: Concept[] = [
  makeConcept("c1", { type: "method", evidenceCount: 2 }),
  makeConcept("c2", { type: "method", evidenceCount: 1, tags: ["tagX"] }),
  makeConcept("c3", { type: "tool", lifecycle: "retired", evidenceCount: 3 }),
  makeConcept("c4", { evidenceCount: 1 }),
  makeConcept("c5", { lifecycle: "retired", evidenceCount: 2 }),
  makeConcept("c6", { type: "ghost" }),
];
const RELATIONS: Relation[] = [makeRelation("r1", "c1", "c2"), makeRelation("r2", "c1", "c3")];

describe("core/projection-group-summaries 分组汇总计数（v3.1 M25）", () => {
  it("按类型分组：注册类型 label、孤儿 type 兜底、未分类兜底组存在且殿后", () => {
    const source = makeSource(buildFixtureOntology(), CONCEPTS, RELATIONS);
    const summary = summarizeConceptGroupCounts(source);

    expect(summary.by_type.map((g) => g.group_key)).toEqual([
      "method",
      "tool",
      "ghost",
      "uncategorized",
    ]);
    expect(summary.by_type[0]).toMatchObject({
      group_key: "method",
      label: "方法论",
      concept_count: 2,
      relation_count_total: 3,
      evidence_count_total: 3,
    });
    expect(summary.by_type[1]).toMatchObject({
      group_key: "tool",
      label: "工具",
      concept_count: 1,
      relation_count_total: 1,
      evidence_count_total: 3,
    });
    // 孤儿 type key 读侧容忍：以 key 为组名，计数如实
    expect(summary.by_type[2]).toMatchObject({
      group_key: "ghost",
      label: "ghost",
      concept_count: 1,
      relation_count_total: 0,
      evidence_count_total: 0,
    });
    expect(summary.by_type[3]).toMatchObject({
      group_key: "uncategorized",
      label: "未分类",
      concept_count: 2,
      relation_count_total: 0,
      evidence_count_total: 3,
    });
    expect(ConceptGroupSummariesResponseSchema.safeParse(summary).success).toBe(true);
  });

  it("按生命周期分组：启用中/已退役两态均计入且 active 恒先", () => {
    const source = makeSource(buildFixtureOntology(), CONCEPTS, RELATIONS);
    const summary = summarizeConceptGroupCounts(source);

    expect(summary.by_lifecycle.map((g) => g.group_key)).toEqual(["active", "retired"]);
    expect(summary.by_lifecycle[0]).toMatchObject({
      group_key: "active",
      label: "启用中",
      concept_count: 4,
      relation_count_total: 3,
      evidence_count_total: 4,
    });
    expect(summary.by_lifecycle[1]).toMatchObject({
      group_key: "retired",
      label: "已退役",
      concept_count: 2,
      relation_count_total: 1,
      evidence_count_total: 5,
    });
  });

  it("组级计数与概念投影明细一致（listConceptsProjection 同口径聚合）", () => {
    const source = makeSource(buildFixtureOntology(), CONCEPTS, RELATIONS);
    const summary = summarizeConceptGroupCounts(source);
    const cards = listConceptsProjection(source).items;

    const sumBy = (
      groups: {
        concept_count: number;
        relation_count_total: number;
        evidence_count_total: number;
      }[],
    ) =>
      groups.reduce(
        (acc, g) => ({
          concept: acc.concept + g.concept_count,
          relation: acc.relation + g.relation_count_total,
          evidence: acc.evidence + g.evidence_count_total,
        }),
        { concept: 0, relation: 0, evidence: 0 },
      );

    const typeTotals = sumBy(summary.by_type);
    expect(typeTotals.concept).toBe(cards.length);
    expect(typeTotals.relation).toBe(cards.reduce((s, c) => s + c.relations_count, 0));
    expect(typeTotals.evidence).toBe(cards.reduce((s, c) => s + c.evidence_count, 0));
    expect(sumBy(summary.by_lifecycle)).toEqual(typeTotals);
  });

  it("可选 domainId 过滤生效（与概念库域判定同源：match_tags 命中 d-custom）", () => {
    const source = makeSource(buildFixtureOntology(), CONCEPTS, RELATIONS);
    const filtered = summarizeConceptGroupCounts(source, "d-custom");

    // 仅 c2（tags 含 tagX）有效归属 d-custom
    expect(filtered.by_type).toHaveLength(1);
    expect(filtered.by_type[0]).toMatchObject({
      group_key: "method",
      concept_count: 1,
      relation_count_total: 1,
      evidence_count_total: 1,
    });
    expect(filtered.by_lifecycle).toHaveLength(1);
    expect(filtered.by_lifecycle[0]).toMatchObject({
      group_key: "active",
      label: "启用中",
      concept_count: 1,
    });

    // 过滤到空域时两维度均为空数组（不产兜底空组）
    const empty = summarizeConceptGroupCounts(source, "d-none");
    expect(empty.by_type).toEqual([]);
    expect(empty.by_lifecycle).toEqual([]);
  });

  it("空库：两维度均为空数组且合同形态成立", () => {
    const source = makeSource(buildFixtureOntology(), [], []);
    const summary = summarizeConceptGroupCounts(source);
    expect(summary.by_type).toEqual([]);
    expect(summary.by_lifecycle).toEqual([]);
    expect(() => ConceptGroupSummariesResponseSchema.parse(summary)).not.toThrow();
  });

  it("卡片投影携带 lifecycle（v3.1 M25）：生命周期分组成员归组与组头计数同源", () => {
    const source = makeSource(buildFixtureOntology(), CONCEPTS, RELATIONS);
    const cards = listConceptsProjection(source).items;
    const lifecycleOf = (id: string) => cards.find((card) => card.id === id)?.lifecycle;
    // 已退役概念如实投影，启用中概念缺省 active；两端（组头计数与成员归组）同谓词。
    expect(lifecycleOf("c3")).toBe("retired");
    expect(lifecycleOf("c5")).toBe("retired");
    expect(lifecycleOf("c1")).toBe("active");
    for (const card of cards) {
      expect(["active", "retired"]).toContain(card.lifecycle);
    }
  });
});
