import {
  API_PATHS,
  type DedupeAcceptRequest,
  type DedupeAcceptResponse,
  type DedupeBatchAcceptRequest,
  type DedupeBatchAcceptResponse,
  type DedupeRejectRequest,
  type DedupeRejectResponse,
  type DedupeScanQuery,
  type DedupeScanResponse,
  type RelationPreviewQuery,
  type RelationPreviewResponse,
  type RelationSuggestionAcceptRequest,
  type RelationSuggestionAcceptResponse,
  type RelationSuggestionRejectRequest,
  type RelationSuggestionRejectResponse,
  type RelationSuggestionsQuery,
  type RelationSuggestionsResponse,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

/**
 * v3.0 M23 API 方法分组（确定性建库辅助：VAL-14 去重候选 / VAL-15 建图建议与写入前预览）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const m23ApiClient = {
  /** GET /api/assist/dedupe — 去重候选扫描（按需只读投影，零写入副作用）。 */
  scanDedupeCandidates(query?: Partial<DedupeScanQuery>): Promise<DedupeScanResponse> {
    const url = withQuery(API_PATHS.ASSIST_DEDUPE, {
      domain_id: query?.domain_id,
    });
    return requestJson<DedupeScanResponse>(url);
  },

  /** POST /api/assist/dedupe/accept — 单条采纳（200 直写 / 202 转维护者审批提案）。 */
  acceptDedupeCandidate(payload: DedupeAcceptRequest): Promise<DedupeAcceptResponse> {
    return requestJson<DedupeAcceptResponse>(API_PATHS.ASSIST_DEDUPE_ACCEPT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/assist/dedupe/batch-accept — 批量采纳（含歧义候选时 422 原样透传）。 */
  batchAcceptDedupeCandidates(
    payload: DedupeBatchAcceptRequest,
  ): Promise<DedupeBatchAcceptResponse> {
    return requestJson<DedupeBatchAcceptResponse>(API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/assist/dedupe/reject — 永久忽略候选（写 decisions.yaml 裁决记录）。 */
  rejectDedupeCandidate(payload: DedupeRejectRequest): Promise<DedupeRejectResponse> {
    return requestJson<DedupeRejectResponse>(API_PATHS.ASSIST_DEDUPE_REJECT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/assist/relations/suggestions — 建图建议扫描（共现 ‖ 拓扑双路隔离投影）。 */
  fetchRelationSuggestions(
    query?: Partial<RelationSuggestionsQuery>,
  ): Promise<RelationSuggestionsResponse> {
    const url = withQuery(API_PATHS.ASSIST_RELATION_SUGGESTIONS, {
      domain_id: query?.domain_id,
      limit: query?.limit !== undefined ? String(query.limit) : undefined,
    });
    return requestJson<RelationSuggestionsResponse>(url);
  },

  /** GET /api/assist/relations/preview — 写入前 1 跳预览（只读，零写入副作用）。 */
  fetchRelationPreview(query: RelationPreviewQuery): Promise<RelationPreviewResponse> {
    const url = withQuery(API_PATHS.ASSIST_RELATION_PREVIEW, {
      source_id: query.source_id,
      target_id: query.target_id,
      relation_type: query.relation_type,
    });
    return requestJson<RelationPreviewResponse>(url);
  },

  /** POST /api/assist/relations/accept — 确认建议并落盘（200 直写 / 202 转维护者审批提案）。 */
  acceptRelationSuggestion(
    payload: RelationSuggestionAcceptRequest,
  ): Promise<RelationSuggestionAcceptResponse> {
    return requestJson<RelationSuggestionAcceptResponse>(API_PATHS.ASSIST_RELATION_ACCEPT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/assist/relations/reject — 永久忽略建图建议。 */
  rejectRelationSuggestion(
    payload: RelationSuggestionRejectRequest,
  ): Promise<RelationSuggestionRejectResponse> {
    return requestJson<RelationSuggestionRejectResponse>(API_PATHS.ASSIST_RELATION_REJECT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};
