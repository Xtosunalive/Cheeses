import {
  API_PATHS,
  type AliasGlossaryEntryUpdateRequest,
  type AliasGlossaryEntryUpsertRequest,
  type AliasGlossaryResponse,
  type AliasGlossaryWriteResponse,
  type ConceptGroupSummariesResponse,
  type FarClusterHintsResponse,
  type GraphComponentsResponse,
  type RelationImpactPreviewQuery,
  type RelationImpactPreviewResponse,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

function aliasGlossaryByCanonicalPath(canonical: string): string {
  return API_PATHS.ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL.replace(
    ":canonical",
    encodeURIComponent(canonical),
  );
}

/**
 * v3.1 M25 API 方法分组（全局别名词典 VAL-17 + 只读洞察投影：多跳影响预览 /
 * 图谱独立分量 / 远簇弱连接提示 / 概念分组汇总计数）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 * 读取对全部已认证身份开放；别名词典写仅 Owner（非 Owner 返 403，非法返 422）。
 */
export const m25ApiClient = {
  /** GET /api/ontology/alias-glossary — 读取全局别名词典全量表项（全已认证身份可读）。 */
  listAliasGlossary(): Promise<AliasGlossaryResponse> {
    return requestJson<AliasGlossaryResponse>(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY);
  },

  /** POST /api/ontology/alias-glossary — 新增词典表项（仅 Owner；规范词撞名 / 别名与规范词撞名返 422）。 */
  createAliasGlossaryEntry(
    payload: AliasGlossaryEntryUpsertRequest,
  ): Promise<AliasGlossaryWriteResponse> {
    return requestJson<AliasGlossaryWriteResponse>(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** PUT /api/ontology/alias-glossary/:canonical — 更新表项（规范词不可变，仅改别名/说明，仅 Owner）。 */
  updateAliasGlossaryEntry(
    canonical: string,
    payload: AliasGlossaryEntryUpdateRequest,
  ): Promise<AliasGlossaryWriteResponse> {
    return requestJson<AliasGlossaryWriteResponse>(aliasGlossaryByCanonicalPath(canonical), {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  /** DELETE /api/ontology/alias-glossary/:canonical — 删除词典表项（仅 Owner，回写全量词典免二次拉取）。 */
  removeAliasGlossaryEntry(canonical: string): Promise<AliasGlossaryWriteResponse> {
    return requestJson<AliasGlossaryWriteResponse>(aliasGlossaryByCanonicalPath(canonical), {
      method: "DELETE",
    });
  },

  /**
   * GET /api/assist/relations/impact-preview — 多跳影响预览（certified + active 边受限 BFS，
   * 预览阶段 0 写副作用）。GET 带 query：自行拼 URL 参数（`max_hops` 仅接受 2 | 3，
   * 缺省 2 时省略参数走服务端默认值）。
   */
  previewRelationImpact(query: RelationImpactPreviewQuery): Promise<RelationImpactPreviewResponse> {
    const url = withQuery(API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW, {
      source_id: query.source_id,
      target_id: query.target_id,
      relation_type: query.relation_type,
      max_hops: query.max_hops !== undefined ? String(query.max_hops) : undefined,
    });
    return requestJson<RelationImpactPreviewResponse>(url);
  },

  /** GET /api/assist/graph/components — 图谱独立连通分量只读清单（懒加载：打开图谱才拉）。 */
  fetchGraphComponents(): Promise<GraphComponentsResponse> {
    return requestJson<GraphComponentsResponse>(API_PATHS.ASSIST_GRAPH_COMPONENTS);
  },

  /** GET /api/assist/graph/far-cluster-hints — 最大分量内跨簇远距离弱连接只读提示（零断言零写）。 */
  fetchFarClusterHints(): Promise<FarClusterHintsResponse> {
    return requestJson<FarClusterHintsResponse>(API_PATHS.ASSIST_FAR_CLUSTER_HINTS);
  },

  /**
   * GET /api/assist/concept-group-summaries — 概念库按类型 / 生命周期分组汇总计数
   * （组级纯只读派生）。GET 带 query：`domainId` 提供时拼 `domain_id` 参数限定域范围，
   * 缺省全库（省略参数）。
   */
  fetchConceptGroupSummaries(domainId?: string): Promise<ConceptGroupSummariesResponse> {
    const url = withQuery(API_PATHS.ASSIST_CONCEPT_GROUP_SUMMARIES, {
      domain_id: domainId,
    });
    return requestJson<ConceptGroupSummariesResponse>(url);
  },
};
