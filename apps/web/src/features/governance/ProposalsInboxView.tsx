import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ChangeProposal, ProposalStatus } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Segmented, Spin, Tabs, theme } from "antd";
import { useEffect, useMemo, useState } from "react";
import { CrossUserClusterCard } from "./CrossUserClusterCard";
import { MyPendingTriageList } from "./MyPendingTriageList";
import { ProposalReviewDrawer } from "./ProposalReviewDrawer";
import { StewardReviewQueue } from "./StewardReviewQueue";

export interface ProposalsInboxViewProps {
  initialTab?: "mine" | "steward";
  onOpenConcept?: (conceptId: string) => void;
  onTabChange?: (tab: "mine" | "steward") => void;
}

function ProposalTabLabel({
  label,
  count,
  testId,
}: {
  label: string;
  count: number;
  testId: string;
}) {
  const { token } = theme.useToken();
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span>{label}</span>
      {count > 0 ? (
        <span
          className="micro inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 tabular-nums"
          style={{
            background: token.colorFillTertiary,
            color: token.colorTextSecondary,
          }}
        >
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ background: token.colorWarning }}
          />
          <span>{count}</span>
        </span>
      ) : null}
    </span>
  );
}

function buildLookupMaps(
  concepts: ReadonlyArray<{ id?: string; name?: string }>,
  domains: ReadonlyArray<{ id: string; name: string }>,
) {
  const conceptNameById = new Map<string, string>();
  for (const item of concepts) {
    if (item.id && item.name) conceptNameById.set(item.id, item.name);
  }
  const domainNameById = new Map<string, string>();
  for (const domain of domains) {
    domainNameById.set(domain.id, domain.name);
  }
  return { conceptNameById, domainNameById };
}

function ProposalsTabBody({
  isLoading,
  isError,
  error,
  onRetry,
  children,
}: {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  children: React.ReactNode;
}) {
  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Spin />
      </div>
    );
  }
  if (isError) {
    return <QueryErrorState error={error} onRetry={onRetry} compact />;
  }
  return <>{children}</>;
}

const STATUS_FILTER_OPTIONS: Array<{ label: string; value: "all" | ProposalStatus }> = [
  { label: "全部", value: "all" },
  { label: "待审批", value: "pending" },
  { label: "已批准", value: "approved" },
  { label: "已驳回", value: "rejected" },
  { label: "已过期", value: "superseded" },
  { label: "已撤回", value: "withdrawn" },
];

function useProposalsInboxData() {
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
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });

  const { conceptNameById, domainNameById } = useMemo(
    () => buildLookupMaps(conceptsQuery.data?.items ?? [], domainsQuery.data?.domains ?? []),
    [conceptsQuery.data, domainsQuery.data],
  );

  return { mineQuery, stewardQuery, conceptNameById, domainNameById };
}

/**
 * 治理工作台（`#/governance`）：
 * 分 Tab 展示「我的申请」与「待我审批」，支持状态筛选、撤回与抽屉内前后对比审批。
 */
export function ProposalsInboxView({
  initialTab = "mine",
  onOpenConcept,
  onTabChange,
}: ProposalsInboxViewProps) {
  const { token } = theme.useToken();
  const [activeTab, setActiveTab] = useState<"mine" | "steward">(initialTab);
  const [statusFilter, setStatusFilter] = useState<"all" | ProposalStatus>("all");
  const [selectedProposal, setSelectedProposal] = useState<{
    proposal: ChangeProposal;
    mode: "mine" | "steward";
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const { mineQuery, stewardQuery, conceptNameById, domainNameById } = useProposalsInboxData();

  const filterByStatus = (list: ChangeProposal[]) =>
    statusFilter === "all" ? list : list.filter((p) => p.status === statusFilter);
  const crossUserClusterProposals = filterByStatus(stewardQuery.data?.items ?? []).filter(
    (proposal) => proposal.target_kind === "cluster",
  );
  const pendingMineCount = mineQuery.data?.pending_mine_count ?? 0;
  const pendingStewardCount =
    stewardQuery.data?.pending_steward_count ?? mineQuery.data?.pending_steward_count ?? 0;

  return (
    <div
      className="h-full overflow-y-auto px-6 py-4"
      style={{ background: token.colorBgContainer }}
      data-testid="governance-inbox-view"
    >
      <SemanticPageTitle title="待办" />
      <div className="mx-auto max-w-4xl">
        <Tabs
          activeKey={activeTab}
          onChange={(nextKey) => {
            const nextTab = nextKey === "steward" ? "steward" : "mine";
            setActiveTab(nextTab);
            onTabChange?.(nextTab);
          }}
          tabBarExtraContent={
            <Segmented
              size="small"
              value={statusFilter}
              onChange={(val) => setStatusFilter(val as "all" | ProposalStatus)}
              options={STATUS_FILTER_OPTIONS}
              data-testid="proposals-status-filter"
            />
          }
          items={[
            {
              key: "mine",
              label: (
                <ProposalTabLabel
                  label="我的申请"
                  count={pendingMineCount}
                  testId="tab-my-proposals"
                />
              ),
              children: (
                <ProposalsTabBody
                  isLoading={mineQuery.isLoading}
                  isError={mineQuery.isError}
                  error={mineQuery.error}
                  onRetry={() => void mineQuery.refetch()}
                >
                  <MyPendingTriageList
                    items={filterByStatus(mineQuery.data?.items ?? [])}
                    conceptNameById={conceptNameById}
                    onSelectProposal={(proposal) => setSelectedProposal({ proposal, mode: "mine" })}
                  />
                </ProposalsTabBody>
              ),
            },
            {
              key: "steward",
              label: (
                <ProposalTabLabel
                  label="待我审批"
                  count={pendingStewardCount}
                  testId="tab-steward-queue"
                />
              ),
              children: (
                <ProposalsTabBody
                  isLoading={stewardQuery.isLoading}
                  isError={stewardQuery.isError}
                  error={stewardQuery.error}
                  onRetry={() => void stewardQuery.refetch()}
                >
                  <CrossUserClusterCard
                    proposals={crossUserClusterProposals}
                    conceptNameById={conceptNameById}
                    onReviewProposal={(proposal) =>
                      setSelectedProposal({ proposal, mode: "steward" })
                    }
                  />
                  <StewardReviewQueue
                    items={filterByStatus(stewardQuery.data?.items ?? [])}
                    conceptNameById={conceptNameById}
                    onReviewProposal={(proposal) =>
                      setSelectedProposal({ proposal, mode: "steward" })
                    }
                  />
                </ProposalsTabBody>
              ),
            },
          ]}
        />
      </div>

      <ProposalReviewDrawer
        proposal={selectedProposal?.proposal ?? null}
        mode={selectedProposal?.mode ?? "mine"}
        conceptNameById={conceptNameById}
        domainNameById={domainNameById}
        onClose={() => setSelectedProposal(null)}
        onOpenConcept={onOpenConcept}
      />
    </div>
  );
}
