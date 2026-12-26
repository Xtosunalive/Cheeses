import {
  type ConceptWriteResponse,
  type RefreshConceptEvidenceRequest,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * `POST /api/concepts/:id/evidence/refresh`（v3.11 ADR-133）：
 * L1 低风险确定性来源引用基线同步（独立模块，不触碰冻结的 `api-client.ts`）。
 */
export function refreshConceptEvidence(
  conceptId: string,
  payload: RefreshConceptEvidenceRequest,
  options?: { readonly signal?: AbortSignal },
): Promise<ConceptWriteResponse> {
  return requestJson<ConceptWriteResponse>(apiPathHelpers.conceptEvidenceRefresh(conceptId), {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}
