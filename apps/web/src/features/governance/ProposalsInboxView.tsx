import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ChangeProposal } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Badge, Spin, Tabs, Typography, theme } from "antd";
import { useEffect, useMemo, useState } from "react";
import { MyPendingTriageList } from "./MyPendingTriageList";
import { ProposalReviewDrawer } from "./ProposalReviewDrawer";
import { StewardReviewQueue } from "./StewardReviewQueue";

export interface ProposalsInboxViewProps {
  initialTab?: "mine" | "steward";
  onOpenConcept?: (conceptId: string) => void;
  onTabChange?: (tab: "mine" | "steward") => void;
}

/**
 * v2.0 M17 治理工作台（`#/governance`）：
 * 分 Tab 展示「我的提案」与「待我审阅（Steward 队列）」，支持撤回提案与抽屉内审批合并。
 */
export function ProposalsInboxView({
  initialTab = "mine",
  onOpenConcept,
  onTabChange,
}: ProposalsInboxViewProps) {
  const { token } = theme.useToken();
  const [activeTab, setActiveTab] = useState<"mine" | "steward">(initialTab);
  const [selectedProposal, setSelectedProposal] = useState<{
    proposal: ChangeProposal;
    mode: "mine" | "steward";
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const mineQuery = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "mine" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "mine" }),
  });

  const stewardQuery = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "steward_queue" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "steward_queue" }),
  });

  const conceptsQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "all" }),
    queryFn: () => apiClient.listConcepts({ status: "all" }),
    staleTime: 30_000,
  });

  const conceptNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of conceptsQuery.data?.items ?? []) {
      if (item.id && item.name) {
        map.set(item.id, item.name);
      }
    }
    return map;
  }, [conceptsQuery.data]);

  const pendingMineCount = mineQuery.data?.pending_mine_count ?? 0;
  const pendingStewardCount =
    stewardQuery.data?.pending_steward_count ?? mineQuery.data?.pending_steward_count ?? 0;

  const handleTabChange = (nextKey: string) => {
    const nextTab = nextKey === "steward" ? "steward" : "mine";
    setActiveTab(nextTab);
    onTabChange?.(nextTab);
  };

  return (
    <div
      className="h-full overflow-y-auto px-6 py-5"
      style={{ background: token.colorBgContainer }}
      data-testid="governance-inbox-view"
    >
      <SemanticPageTitle title="待办" />

      <div className="mx-auto max-w-4xl space-y-4">
        <Typography.Title level={4} className="m-0!">
          待办
        </Typography.Title>

        <Tabs
          activeKey={activeTab}
          onChange={handleTabChange}
          items={[
            {
              key: "mine",
              label: (
                <span className="inline-flex items-center gap-1.5" data-testid="tab-my-proposals">
                  我的申请
                  {pendingMineCount > 0 ? <Badge count={pendingMineCount} size="small" /> : null}
                </span>
              ),
              children: mineQuery.isLoading ? (
                <div className="flex justify-center py-10">
                  <Spin />
                </div>
              ) : mineQuery.isError ? (
                <QueryErrorState
                  error={mineQuery.error}
                  onRetry={() => void mineQuery.refetch()}
                  compact
                />
              ) : (
                <MyPendingTriageList
                  items={mineQuery.data?.items ?? []}
                  conceptNameById={conceptNameById}
                  onSelectProposal={(proposal) => setSelectedProposal({ proposal, mode: "mine" })}
                />
              ),
            },
            {
              key: "steward",
              label: (
                <span className="inline-flex items-center gap-1.5" data-testid="tab-steward-queue">
                  待我审批
                  {pendingStewardCount > 0 ? (
                    <Badge count={pendingStewardCount} size="small" />
                  ) : null}
                </span>
              ),
              children: stewardQuery.isLoading ? (
                <div className="flex justify-center py-10">
                  <Spin />
                </div>
              ) : stewardQuery.isError ? (
                <QueryErrorState
                  error={stewardQuery.error}
                  onRetry={() => void stewardQuery.refetch()}
                  compact
                />
              ) : (
                <StewardReviewQueue
                  items={stewardQuery.data?.items ?? []}
                  conceptNameById={conceptNameById}
                  onReviewProposal={(proposal) =>
                    setSelectedProposal({ proposal, mode: "steward" })
                  }
                />
              ),
            },
          ]}
        />
      </div>

      <ProposalReviewDrawer
        proposal={selectedProposal?.proposal ?? null}
        mode={selectedProposal?.mode ?? "mine"}
        conceptNameById={conceptNameById}
        onClose={() => setSelectedProposal(null)}
        onOpenConcept={onOpenConcept}
      />
    </div>
  );
}
