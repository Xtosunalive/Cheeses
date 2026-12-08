import { z } from "zod";
import { RelationTypeIdentifierSchema } from "../entities.js";

/**
 * v3.1 M25 建图辅助只读洞察契约（ADR-104 / VAL-15，契约 07 §一；自 assist.ts 拆出守
 * 单文件 ≤ 400 行红线，AGENTS §3——与 VAL-13 validator-concept-types 拆分同一惯例）。
 * 全部为按需纯只读派生投影：0 写副作用、不建 SQLite 持久表、图谱与 MCP 0 渲染未确认边、
 * 零新增运行时依赖；采纳/修复一律沿用既有 Command 写通道与 TALOS 分级。
 */

// --- 多跳影响预览（2–3 跳已确认边只读传播分析） ---

/**
 * 输入边集唯一限定 `relations.yaml` certified + active 已确认边；显式 `visited` 环截断；
 * 超 `max_hops` 截断并置 `truncated: true`；预览阶段 0 写副作用、取消无残留。
 */
// GET /api/assist/relations/impact-preview
export const RelationImpactPreviewQuerySchema = z.strictObject({
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
  max_hops: z.coerce.number().int().min(2).max(3).optional().default(2),
});
export type RelationImpactPreviewQuery = z.infer<typeof RelationImpactPreviewQuerySchema>;

export const ImpactNodeSchema = z.strictObject({
  concept_id: z.string().min(1),
  name: z.string().min(1),
  hop: z.number().int().min(1).max(3),
});
export type ImpactNode = z.infer<typeof ImpactNodeSchema>;

/** 采纳后将沿既有链路被重指（重审/重派）的既有关系清单。 */
export const RepointedRelationSchema = z.strictObject({
  source_id: z.string().min(1),
  source_name: z.string().min(1),
  target_id: z.string().min(1),
  target_name: z.string().min(1),
  relation_type: RelationTypeIdentifierSchema,
});
export type RepointedRelation = z.infer<typeof RepointedRelationSchema>;

export const HopCountSchema = z.strictObject({
  hop: z.number().int().min(1).max(3),
  count: z.number().int().min(0),
});
export type HopCount = z.infer<typeof HopCountSchema>;

export const RelationImpactPreviewResponseSchema = z.strictObject({
  affected_nodes: z.array(ImpactNodeSchema),
  repointed_relations: z.array(RepointedRelationSchema),
  hop_distribution: z.array(HopCountSchema),
  truncated: z.boolean(),
  scanned_at: z.string().min(1),
});
export type RelationImpactPreviewResponse = z.infer<typeof RelationImpactPreviewResponseSchema>;

// --- 图谱独立分量与最大分量内跨簇远距离弱连接提示（纯只读） ---

/**
 * 概念仅读 certified + valid + active、边仅读 certified + active；复用 `cleanup-scanner.ts`
 * 同源无向连通分量口径。远簇提示 `threshold_hops` 缺省 4（即 > 4 跳才提示，`shortest_path_hops`
 * 恒 ≥ 5）；纯只读提示——不断言应连、不产出建议关系类型、与 `v4.0` 问答消费缺口零混用。
 */
export const GraphComponentSchema = z.strictObject({
  component_id: z.number().int().min(1),
  size: z.number().int().min(1),
  concept_ids: z.array(z.string().min(1)).min(1),
  is_largest: z.boolean(),
});
export type GraphComponent = z.infer<typeof GraphComponentSchema>;

// GET /api/assist/graph/components
export const GraphComponentsResponseSchema = z.strictObject({
  components: z.array(GraphComponentSchema),
  component_count: z.number().int().min(0),
  largest_size: z.number().int().min(0),
  scanned_at: z.string().min(1),
});
export type GraphComponentsResponse = z.infer<typeof GraphComponentsResponseSchema>;

export const FarClusterHintSchema = z.strictObject({
  left_concept_id: z.string().min(1),
  left_name: z.string().min(1),
  right_concept_id: z.string().min(1),
  right_name: z.string().min(1),
  shortest_path_hops: z.number().int().min(5),
});
export type FarClusterHint = z.infer<typeof FarClusterHintSchema>;

// GET /api/assist/graph/far-cluster-hints
export const FarClusterHintsResponseSchema = z.strictObject({
  items: z.array(FarClusterHintSchema),
  total: z.number().int().min(0),
  threshold_hops: z.number().int().min(1),
  scanned_at: z.string().min(1),
});
export type FarClusterHintsResponse = z.infer<typeof FarClusterHintsResponseSchema>;

// --- 概念库按类型 / 生命周期分组汇总计数（组级，纯只读派生） ---

/**
 * 按类型分组：已注册 `concept_types[].key/label` + 未分类兜底组（`group_key: "uncategorized"`）；
 * 按生命周期分组覆盖 `active / retired` 两态（概念可见集与既有概念库视图判定一致）。
 */
export const ConceptGroupSummarySchema = z.strictObject({
  group_key: z.string().min(1),
  label: z.string().min(1),
  concept_count: z.number().int().min(0),
  relation_count_total: z.number().int().min(0),
  evidence_count_total: z.number().int().min(0),
});
export type ConceptGroupSummary = z.infer<typeof ConceptGroupSummarySchema>;

// GET /api/assist/concept-group-summaries
export const ConceptGroupSummariesResponseSchema = z.strictObject({
  by_type: z.array(ConceptGroupSummarySchema),
  by_lifecycle: z.array(ConceptGroupSummarySchema),
  scanned_at: z.string().min(1),
});
export type ConceptGroupSummariesResponse = z.infer<typeof ConceptGroupSummariesResponseSchema>;
