import {
  API_PATHS,
  type DocumentEvidencePackResponse,
  type EnableEvidenceOrganizeRequest,
  type EvidenceOrganizeRunOnceResponse,
  type GetEvidenceOrganizeStatusResponse,
  type RunOnceEvidenceOrganizeRequest,
  type UpdateEvidenceOrganizeResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

/**
 * v3.7 W5 客户端方法（ADR-122 / knowledge.pack / UI-R13-01 / UI-R21-01 / UI-R22-01）：
 * - 自动整理持续许可（查询/开启/撤销/单次补跑）；
 * - 按读者动态构造的「对照原文」只读知识包（start_line/end_line 同给时只列含该原段的组）。
 */
export const v37ApiClient = {
  /** GET /api/settings/evidence-organize — 脱敏状态回执（查询即实时核对）。 */
  getEvidenceOrganizeStatus(): Promise<GetEvidenceOrganizeStatusResponse> {
    return requestJson<GetEvidenceOrganizeStatusResponse>(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE);
  },

  /** POST /api/settings/evidence-organize/enable — 本人显式开启（去向 + 范围）。 */
  enableEvidenceOrganize(
    payload: EnableEvidenceOrganizeRequest,
  ): Promise<UpdateEvidenceOrganizeResponse> {
    return requestJson<UpdateEvidenceOrganizeResponse>(
      API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_ENABLE,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  /** POST /api/settings/evidence-organize/disable — 本人显式撤销（保留记录仅置停用）。 */
  disableEvidenceOrganize(): Promise<UpdateEvidenceOrganizeResponse> {
    return requestJson<UpdateEvidenceOrganizeResponse>(
      API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_DISABLE,
      {
        method: "POST",
      },
    );
  },

  /** POST /api/settings/evidence-organize/run-once — 单次明确补跑（不建持续许可）。 */
  runOnceEvidenceOrganize(
    payload: RunOnceEvidenceOrganizeRequest,
  ): Promise<EvidenceOrganizeRunOnceResponse> {
    return requestJson<EvidenceOrganizeRunOnceResponse>(
      API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_RUN_ONCE,
      { method: "POST", body: JSON.stringify(payload) },
    );
  },

  /** GET /api/documents/:id/evidence-pack — 按读者投影的对照原文知识包。 */
  getDocumentEvidencePack(
    id: string,
    query?: { readonly startLine?: number; readonly endLine?: number },
  ): Promise<DocumentEvidencePackResponse> {
    const url = withQuery(apiPathHelpers.documentEvidencePack(id), {
      start_line: query?.startLine !== undefined ? String(query.startLine) : undefined,
      end_line: query?.endLine !== undefined ? String(query.endLine) : undefined,
    });
    return requestJson<DocumentEvidencePackResponse>(url, { cache: "no-store" });
  },
};
