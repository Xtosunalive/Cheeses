import {
  API_PATHS,
  type CleanupListResponse,
  type ConceptTypeUpdateRequest,
  type ConceptTypeUpsertRequest,
  type ConceptTypesResponse,
  type ConceptTypesWriteResponse,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

function conceptTypeByKeyPath(key: string): string {
  return API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", encodeURIComponent(key));
}

/**
 * v3.0 M24 API 方法分组（可选概念类型注册表 VAL-13 + 规则治理清理清单）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const m24ApiClient = {
  /** GET /api/ontology/concept-types — 读取已注册概念类型清单（全已认证身份可读）。 */
  listConceptTypes(): Promise<ConceptTypesResponse> {
    return requestJson<ConceptTypesResponse>(API_PATHS.ONTOLOGY_CONCEPT_TYPES);
  },

  /** POST /api/ontology/concept-types — 注册新概念类型（仅 Owner；非 Owner 返 403，标识重复返 422）。 */
  createConceptType(payload: ConceptTypeUpsertRequest): Promise<ConceptTypesWriteResponse> {
    return requestJson<ConceptTypesWriteResponse>(API_PATHS.ONTOLOGY_CONCEPT_TYPES, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** PUT /api/ontology/concept-types/:key — 更新已有概念类型（标识不可变，仅 Owner）。 */
  updateConceptType(
    key: string,
    payload: ConceptTypeUpdateRequest,
  ): Promise<ConceptTypesWriteResponse> {
    return requestJson<ConceptTypesWriteResponse>(conceptTypeByKeyPath(key), {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  /** DELETE /api/ontology/concept-types/:key — 删除概念类型定义（仅 Owner；已标注概念不改写原文件）。 */
  deleteConceptType(key: string): Promise<ConceptTypesWriteResponse> {
    return requestJson<ConceptTypesWriteResponse>(conceptTypeByKeyPath(key), {
      method: "DELETE",
    });
  },

  /** GET /api/assist/cleanup — 实时只读扫描 5 类规则治理清理清单（零写入副作用）。 */
  fetchCleanupList(): Promise<CleanupListResponse> {
    return requestJson<CleanupListResponse>(API_PATHS.ASSIST_CLEANUP);
  },
};
