import {
  API_PATHS,
  type ChangesSinceResponse,
  type ConceptWriteResponse,
  type CreateChangeProposalRequest,
  type ListProposalsQuery,
  type ListProposalsResponse,
  type ProposalActionResponse,
  type ProposalQueuedResponse,
  type ReviewProposalRequest,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

export function isProposalQueuedResponse(
  res: ConceptWriteResponse | ProposalQueuedResponse,
): res is ProposalQueuedResponse {
  return "queued" in res && res.queued === true;
}

/**
 * v2.0 M17 API 方法分组（协同治理变更提案 / 增量游标轮询）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const m17ApiClient = {
  listGovernanceProposals(query?: Partial<ListProposalsQuery>): Promise<ListProposalsResponse> {
    const url = withQuery(API_PATHS.GOVERNANCE_PROPOSALS, {
      scope: query?.scope,
      status: query?.status,
    });
    return requestJson<ListProposalsResponse>(url);
  },

  createGovernanceProposal(
    payload: CreateChangeProposalRequest,
  ): Promise<ProposalQueuedResponse | ProposalActionResponse> {
    return requestJson<ProposalQueuedResponse | ProposalActionResponse>(
      API_PATHS.GOVERNANCE_PROPOSALS,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  approveGovernanceProposal(
    id: string,
    payload?: ReviewProposalRequest,
  ): Promise<ProposalActionResponse> {
    return requestJson<ProposalActionResponse>(apiPathHelpers.governanceProposalApprove(id), {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  },

  rejectGovernanceProposal(
    id: string,
    payload?: ReviewProposalRequest,
  ): Promise<ProposalActionResponse> {
    return requestJson<ProposalActionResponse>(apiPathHelpers.governanceProposalReject(id), {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  },

  withdrawGovernanceProposal(id: string): Promise<ProposalActionResponse> {
    return requestJson<ProposalActionResponse>(apiPathHelpers.governanceProposalWithdraw(id), {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  fetchChangesSince(cursor?: number, limit?: number): Promise<ChangesSinceResponse> {
    const url = withQuery(API_PATHS.SYSTEM_CHANGES_SINCE, {
      cursor: cursor !== undefined ? String(cursor) : undefined,
      limit: limit !== undefined ? String(limit) : undefined,
    });
    return requestJson<ChangesSinceResponse>(url);
  },
};
