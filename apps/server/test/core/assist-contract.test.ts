import {
  API_PATHS,
  type AliasGlossaryEntryUpdateRequest,
  AliasGlossaryEntryUpdateRequestSchema,
  type AliasGlossaryEntryUpsertRequest,
  AliasGlossaryEntryUpsertRequestSchema,
  AliasGlossaryResponseSchema,
  type ConceptGroupSummary,
  ConceptGroupSummarySchema,
  DedupeMatchReasonSchema,
  type FarClusterHint,
  FarClusterHintSchema,
  FarClusterHintsResponseSchema,
  GraphComponentSchema,
  GraphComponentsResponseSchema,
  HopCountSchema,
  type ImpactNode,
  ImpactNodeSchema,
  type RelationImpactPreviewQuery,
  RelationImpactPreviewQuerySchema,
  RelationImpactPreviewResponseSchema,
  type RelationSuggestion,
  RelationSuggestionSchema,
  type RepointedRelation,
  RepointedRelationSchema,
  type WindowCooccurrenceHit,
  WindowCooccurrenceHitSchema,
  type WindowCooccurrenceScore,
  WindowCooccurrenceScoreSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";

/**
 * v3.1 M25 契约形态守卫（ADR-104 / VAL-15 / VAL-17，契约 06/07）：Wave 1 只落契约——
 * 本测试锁定别名词典 API 四件套、段落/行窗口共现（与文档级共现正交）、多跳影响预览、
 * 图谱独立分量与远簇弱连接提示、分组汇总计数与新路由常量的合同形态；
 * 路由接线 / UI / assist 域接入由 Wave 2 验（本次未验）。
 */

const WINDOW_HIT: WindowCooccurrenceHit = {
  document_id: "doc-1",
  relative_path: "notes/kafka.md",
  title: "Kafka 笔记",
  line: 12,
  locator: "L12",
  excerpt: "[[Kafka]] 与 [[死信队列]] 同段出现",
};

const BASE_SUGGESTION: RelationSuggestion = {
  fingerprint: "fp-1",
  source: { concept_id: "c1", name: "Kafka", domain_ids: [], domain_names: [] },
  target: { concept_id: "c2", name: "死信队列", domain_ids: [], domain_names: [] },
  recommended_relation_type: "RELATED_TO",
  allowed_relation_types: ["RELATED_TO"],
  cooccurrence: { score: 0.5, shared_doc_count: 1, shared_docs: [] },
  topology: { score: 0.2, common_neighbor_count: 0, common_neighbor_names: [], adamic_adar: 0 },
  combined_score: 0.35,
  rationale_draft: "共现与拓扑双路依据草稿",
  cross_author: false,
  cross_domain: false,
  requires_steward_approval: false,
};

describe("v3.1 M25 契约形态守卫（assist / ontology / 常量）", () => {
  it("别名词典 API 四件套：GET / POST / PUT / 写响应合同形态成立", () => {
    const upsert: AliasGlossaryEntryUpsertRequest = {
      canonical: "Kafka",
      aliases: ["卡夫卡"],
      description: "消息系统规范词",
    };
    expect(AliasGlossaryEntryUpsertRequestSchema.parse(upsert)).toEqual(upsert);
    // POST 必填 canonical 缺失即拒绝
    expect(AliasGlossaryEntryUpsertRequestSchema.safeParse({ aliases: ["卡夫卡"] }).success).toBe(
      false,
    );

    const update: AliasGlossaryEntryUpdateRequest = { aliases: ["卡夫卡", "K8S 消息"] };
    expect(AliasGlossaryEntryUpdateRequestSchema.parse(update)).toEqual(update);
    // PUT 不接受改 canonical（不可变）
    expect(
      AliasGlossaryEntryUpdateRequestSchema.safeParse({ canonical: "Kafka", aliases: ["x"] })
        .success,
    ).toBe(false);

    expect(() =>
      AliasGlossaryResponseSchema.parse({
        items: [{ canonical: "Kafka", aliases: ["卡夫卡"] }],
        ontology_version: 2,
      }),
    ).not.toThrow();
  });

  it("DedupeMatchReason 增 alias_glossary 档：桥接档放行、未知档拒绝", () => {
    expect(DedupeMatchReasonSchema.parse("alias_glossary")).toBe("alias_glossary");
    expect(DedupeMatchReasonSchema.parse("exact_norm")).toBe("exact_norm");
    expect(DedupeMatchReasonSchema.safeParse("bogus_reason").success).toBe(false);
  });

  it("段落/行窗口共现：命中条目与窗口计分合同成立，行号/locator 下钻字段齐备", () => {
    const score: WindowCooccurrenceScore = {
      score: 0.8,
      shared_window_count: 2,
      hits: [WINDOW_HIT],
    };
    expect(WindowCooccurrenceScoreSchema.parse(score)).toEqual(score);
    expect(WindowCooccurrenceHitSchema.safeParse({ ...WINDOW_HIT, line: 0 }).success).toBe(false);
    // hits 缺省空数组
    expect(WindowCooccurrenceScoreSchema.parse({ score: 0, shared_window_count: 0 })).toMatchObject(
      {
        hits: [],
      },
    );
  });

  it("RelationSuggestion.window_cooccurrence 可选且不改变 combined_score 公式", () => {
    // 无窗口级依据（旧建议形态）照常解析——安全降级仅保留文档级共现
    expect(RelationSuggestionSchema.parse(BASE_SUGGESTION)).toMatchObject({ fingerprint: "fp-1" });
    // 携带窗口级依据（细粒度展示 / L{n} 下钻），combined_score 仍为独立字段
    const withWindow = RelationSuggestionSchema.parse({
      ...BASE_SUGGESTION,
      window_cooccurrence: { score: 0.9, shared_window_count: 3, hits: [WINDOW_HIT] },
    });
    expect(withWindow.window_cooccurrence?.hits[0]?.locator).toBe("L12");
    expect(withWindow.combined_score).toBe(0.35);
  });

  it("多跳影响预览查询：max_hops 缺省 2、字符串 coerce 收敛、超 3 跳拒绝", () => {
    // 缺省 max_hops：省略传参即默认 2 跳（输入侧可省，解析后必填）
    const bare = { source_id: "c1", target_id: "c2", relation_type: "RELATED_TO" };
    expect(RelationImpactPreviewQuerySchema.parse(bare)).toMatchObject({ max_hops: 2 });
    const query: RelationImpactPreviewQuery = { ...bare, max_hops: 2 };
    expect(RelationImpactPreviewQuerySchema.parse({ ...bare, max_hops: "3" })).toMatchObject({
      max_hops: 3,
    });
    expect(RelationImpactPreviewQuerySchema.safeParse({ ...query, max_hops: 4 }).success).toBe(
      false,
    );
    expect(RelationImpactPreviewQuerySchema.safeParse({ ...query, max_hops: 1 }).success).toBe(
      false,
    );
    // 预览响应合同形态（truncated 截断标记 + scanned_at）
    expect(() =>
      RelationImpactPreviewResponseSchema.parse({
        affected_nodes: [{ concept_id: "c9", name: "下游概念", hop: 2 }],
        repointed_relations: [],
        hop_distribution: [{ hop: 2, count: 1 }],
        truncated: false,
        scanned_at: "2026-12-09T00:00:00.000Z",
      }),
    ).not.toThrow();
  });

  it("多跳影响预览响应：受影响节点 / 重指关系 / 跳数分布合同成立", () => {
    const node: ImpactNode = { concept_id: "c9", name: "下游概念", hop: 2 };
    expect(ImpactNodeSchema.parse(node)).toEqual(node);
    expect(ImpactNodeSchema.safeParse({ ...node, hop: 4 }).success).toBe(false);

    const repointed: RepointedRelation = {
      source_id: "c1",
      source_name: "Kafka",
      target_id: "c2",
      target_name: "死信队列",
      relation_type: "RELATED_TO",
    };
    expect(RepointedRelationSchema.parse(repointed)).toEqual(repointed);
    expect(HopCountSchema.parse({ hop: 3, count: 2 })).toMatchObject({ count: 2 });
  });

  it("图谱独立分量与远簇弱连接提示：is_largest、threshold_hops 缺省语义与下限合同成立", () => {
    expect(() =>
      GraphComponentSchema.parse({
        component_id: 1,
        size: 3,
        concept_ids: ["c1", "c2", "c3"],
        is_largest: true,
      }),
    ).not.toThrow();
    expect(
      GraphComponentSchema.safeParse({
        component_id: 1,
        size: 0,
        concept_ids: [],
        is_largest: false,
      }).success,
    ).toBe(false);
    expect(() =>
      GraphComponentsResponseSchema.parse({
        components: [
          { component_id: 1, size: 3, concept_ids: ["c1", "c2", "c3"], is_largest: true },
          { component_id: 2, size: 1, concept_ids: ["c4"], is_largest: false },
        ],
        component_count: 2,
        largest_size: 3,
        scanned_at: "2026-12-09T00:00:00.000Z",
      }),
    ).not.toThrow();

    const hint: FarClusterHint = {
      left_concept_id: "c1",
      left_name: "Kafka",
      right_concept_id: "c9",
      right_name: "远端概念",
      shortest_path_hops: 5,
    };
    expect(FarClusterHintSchema.parse(hint)).toEqual(hint);
    // threshold_hops 缺省 4 意味着仅 >4 跳才提示：最短路径 4 跳不构成提示（下限 5）
    expect(FarClusterHintSchema.safeParse({ ...hint, shortest_path_hops: 4 }).success).toBe(false);
    expect(() =>
      FarClusterHintsResponseSchema.parse({
        items: [hint],
        total: 1,
        threshold_hops: 4,
        scanned_at: "2026-12-09T00:00:00.000Z",
      }),
    ).not.toThrow();
  });

  it("概念库分组汇总计数条目合同：组键/标签/三计数字段齐备", () => {
    const group: ConceptGroupSummary = {
      group_key: "uncategorized",
      label: "未分类",
      concept_count: 2,
      relation_count_total: 0,
      evidence_count_total: 3,
    };
    expect(ConceptGroupSummarySchema.parse(group)).toEqual(group);
    expect(ConceptGroupSummarySchema.safeParse({ ...group, concept_count: -1 }).success).toBe(
      false,
    );
  });

  it("v3.1 新增路由常量与既有 ASSIST_/ONTOLOGY_ 命名同风格", () => {
    expect(API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW).toBe("/api/assist/relations/impact-preview");
    expect(API_PATHS.ASSIST_GRAPH_COMPONENTS).toBe("/api/assist/graph/components");
    expect(API_PATHS.ASSIST_FAR_CLUSTER_HINTS).toBe("/api/assist/graph/far-cluster-hints");
    expect(API_PATHS.ASSIST_CONCEPT_GROUP_SUMMARIES).toBe("/api/assist/concept-group-summaries");
    expect(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY).toBe("/api/ontology/alias-glossary");
    expect(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL).toBe(
      "/api/ontology/alias-glossary/:canonical",
    );
  });
});
