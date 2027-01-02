import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";

/** 获取当前用户待处理申请总计数（我的待审申请 ∪ 待我审批申请，按 proposal_id 去重）。 */
export function useGovernancePendingCount(enabled = true): number {
  const queryEnabled = enabled && typeof apiClient.listGovernanceProposals === "function";
  const mineQuery = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "mine", status: "pending" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "mine", status: "pending" }),
    enabled: queryEnabled,
    staleTime: 15_000,
  });
  const stewardQuery = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "steward_queue", status: "pending" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "steward_queue", status: "pending" }),
    enabled: queryEnabled,
    staleTime: 15_000,
  });
  const ids = new Set<string>();
  for (const p of mineQuery.data?.items ?? []) ids.add(p.proposal_id);
  for (const p of stewardQuery.data?.items ?? []) ids.add(p.proposal_id);
  return ids.size;
}
