import type {
  ConceptActivityResponse,
  ConceptObservabilityResponse,
  DomainAssetsTreeResponse,
  PatchDocumentAuthorRequest,
  PatchDocumentAuthorResponse,
  PutDomainStewardsRequest,
  PutDomainStewardsResponse,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * v2.0 M16 API 方法分组（数据源作者归属 / Glossary 域关联资产树与 Steward / 概念观测与活动流）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const m16ApiClient = {
  patchDocumentAuthor(
    id: string,
    payload: PatchDocumentAuthorRequest,
  ): Promise<PatchDocumentAuthorResponse> {
    return requestJson<PatchDocumentAuthorResponse>(
      `/api/documents/${encodeURIComponent(id)}/author`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
  },

  getDomainAssetsTree(id: string): Promise<DomainAssetsTreeResponse> {
    return requestJson<DomainAssetsTreeResponse>(
      `/api/domains/${encodeURIComponent(id)}/assets-tree`,
    );
  },

  putDomainStewards(
    id: string,
    payload: PutDomainStewardsRequest,
  ): Promise<PutDomainStewardsResponse> {
    return requestJson<PutDomainStewardsResponse>(
      `/api/domains/${encodeURIComponent(id)}/stewards`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  },

  getConceptObservability(id: string): Promise<ConceptObservabilityResponse> {
    return requestJson<ConceptObservabilityResponse>(
      `/api/concepts/${encodeURIComponent(id)}/observability`,
    );
  },

  getConceptActivity(id: string): Promise<ConceptActivityResponse> {
    return requestJson<ConceptActivityResponse>(`/api/concepts/${encodeURIComponent(id)}/activity`);
  },
};
