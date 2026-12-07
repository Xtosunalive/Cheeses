import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";

/** 获取当前用户治理待办总计数（本人待审提案 + Steward 待审队列）。 */
export function useGovernancePendingCount(): number {
  const query = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "mine" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "mine" }),
    enabled: typeof apiClient.listGovernanceProposals === "function",
    staleTime: 15_000,
  });
  return (query.data?.pending_mine_count ?? 0) + (query.data?.pending_steward_count ?? 0);
}
