import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import {
  type ConceptGroupBy,
  type ConceptGroupJump,
  type ConceptStatusFilter,
  DEFAULT_DOMAIN_ID,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Drawer, Tabs, theme } from "antd";
import { useEffect, useMemo, useState } from "react";
import { ConceptsOverview } from "./ConceptsOverview";
import { CreateZoneModal } from "./CreateZoneModal";
import { GlossaryAssetsTab } from "./GlossaryAssetsTab";
import { GlossaryDomainHeader } from "./GlossaryDomainHeader";
import { GlossaryDomainSidebar, type GlossaryScope } from "./GlossaryDomainSidebar";
import { StewardAssignModal } from "./StewardAssignModal";
import { ZoneDetailPage } from "./ZoneDetailPage";

export interface GlossaryWorkspaceProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  onOpenDocument: (documentId: string) => void;
  onJumpTarget: (jump: ConceptGroupJump) => void;
  onDomainNameResolved?: (name: string) => void;
  initialScope?: GlossaryScope;
  initialFilters?: {
    status?: ConceptStatusFilter;
    tag?: string;
    groupBy?: ConceptGroupBy;
    q?: string;
  };
  onRouteSync?: (next: {
    scope: GlossaryScope;
    status: ConceptStatusFilter;
    tag: string;
    groupBy: ConceptGroupBy;
    q: string;
  }) => void;
}

/**
 * 概念库统一工作区（v2.0 M16 / ADR-090）：
 * 左域树（全部概念 / 待我处理 / 未归域 / 自定义知识域）+ 右侧概念列表/域工作区（域头 + 概念/关联资产双 Tab）。
 */
export function GlossaryWorkspace({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
  onOpenDocument,
  onJumpTarget,
  onDomainNameResolved,
  initialScope,
  initialFilters,
  onRouteSync,
}: GlossaryWorkspaceProps) {
  const { token } = theme.useToken();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";

  const [scope, setScope] = useState<GlossaryScope>(initialScope ?? { kind: "all" });
  const [domainTab, setDomainTab] = useState<"concepts" | "assets">("concepts");
  const [createDomainOpen, setCreateDomainOpen] = useState(false);
  const [stewardModalOpen, setStewardModalOpen] = useState(false);
  const [editDrawerDomainId, setEditDrawerDomainId] = useState<string | null>(null);

  useEffect(() => {
    if (initialScope) {
      setScope(initialScope);
      setDomainTab("concepts");
    }
  }, [initialScope]);

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });

  // 用于左树「待我处理」角标计数（仅当前登录用户可见的待确认候选数 + 协同治理待办数）
  const pendingCountQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "pending" }),
    queryFn: () => apiClient.listConcepts({ status: "pending" }),
    staleTime: 15_000,
  });

  const hasGovernanceEndpoint = typeof apiClient.listGovernanceProposals === "function";
  const governanceCountQuery = useQuery({
    queryKey: queryKeys.governanceProposals({ scope: "mine" }),
    queryFn: () => apiClient.listGovernanceProposals({ scope: "mine" }),
    enabled: hasGovernanceEndpoint,
    staleTime: 15_000,
  });

  const domains = domainsQuery.data?.domains ?? [];
  const activeDomain = useMemo(() => {
    if (scope.kind !== "domain") return undefined;
    return domains.find((d) => d.id === scope.domainId);
  }, [domains, scope]);

  useEffect(() => {
    if (activeDomain?.name) {
      onDomainNameResolved?.(activeDomain.name);
    } else if (scope.kind !== "domain") {
      onDomainNameResolved?.("");
    }
  }, [activeDomain?.name, scope.kind, onDomainNameResolved]);

  const handleSelectScope = (next: GlossaryScope) => {
    setScope(next);
    setDomainTab("concepts");
    onRouteSync?.({
      scope: next,
      status: next.kind === "pending" ? "pending" : (initialFilters?.status ?? "all"),
      tag: initialFilters?.tag ?? "",
      groupBy: initialFilters?.groupBy ?? "domain",
      q: initialFilters?.q ?? "",
    });
  };

  const governancePendingCount =
    (governanceCountQuery.data?.pending_mine_count ?? 0) +
    (governanceCountQuery.data?.pending_steward_count ?? 0);
  const pendingCount = (pendingCountQuery.data?.counts.pending ?? 0) + governancePendingCount;

  const overviewInitialFilters = useMemo(() => {
    if (scope.kind === "pending") {
      return { ...initialFilters, status: "pending" as const };
    }
    return initialFilters;
  }, [scope.kind, initialFilters]);

  const scopeKey = scope.kind === "domain" ? `domain:${scope.domainId}` : `scope:${scope.kind}`;

  return (
    <div
      className="flex h-full min-h-0 w-full flex-1 overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="glossary-workspace"
    >
      <SemanticPageTitle title={activeDomain ? `概念库 / ${activeDomain.name}` : "概念库"} />

      <GlossaryDomainSidebar
        domains={domains}
        scope={scope}
        pendingCount={pendingCount}
        isOwner={isOwner}
        onSelectScope={handleSelectScope}
        onCreateDomain={() => setCreateDomainOpen(true)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {scope.kind === "domain" && activeDomain ? (
          <>
            <div className="shrink-0 px-6 pt-4">
              <GlossaryDomainHeader
                domain={activeDomain}
                isOwner={isOwner}
                onAssignStewards={() => setStewardModalOpen(true)}
                onEditDomain={() => setEditDrawerDomainId(activeDomain.id)}
              />
              <Tabs
                activeKey={domainTab}
                onChange={(key) => setDomainTab(key as "concepts" | "assets")}
                tabBarStyle={{ marginBottom: 0 }}
                items={[
                  {
                    key: "concepts",
                    label: <span data-testid="glossary-tab-concepts">概念</span>,
                  },
                  {
                    key: "assets",
                    label: <span data-testid="glossary-tab-assets">关联资产</span>,
                  },
                ]}
              />
            </div>

            {domainTab === "concepts" ? (
              <ConceptsOverview
                key={scopeKey}
                embedded
                domainId={activeDomain.id}
                onOpenCertified={onOpenCertified}
                onOpenPending={onOpenPending}
                onOpenCreateConcept={onOpenCreateConcept}
                onJumpTarget={onJumpTarget}
                initialFilters={overviewInitialFilters}
                onFiltersChange={(filters) => onRouteSync?.({ scope, ...filters })}
              />
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                <GlossaryAssetsTab domainId={activeDomain.id} onOpenDocument={onOpenDocument} />
              </div>
            )}
          </>
        ) : (
          <ConceptsOverview
            key={scopeKey}
            embedded
            domainId={scope.kind === "unassigned" ? DEFAULT_DOMAIN_ID : undefined}
            onOpenCertified={onOpenCertified}
            onOpenPending={onOpenPending}
            onOpenCreateConcept={onOpenCreateConcept}
            onJumpTarget={onJumpTarget}
            initialFilters={overviewInitialFilters}
            onFiltersChange={(filters) => onRouteSync?.({ scope, ...filters })}
          />
        )}
      </div>

      <CreateZoneModal
        open={createDomainOpen}
        onClose={() => setCreateDomainOpen(false)}
        onCreated={(domain) => {
          setCreateDomainOpen(false);
          handleSelectScope({ kind: "domain", domainId: domain.id });
        }}
      />

      {activeDomain ? (
        <StewardAssignModal
          open={stewardModalOpen}
          domain={activeDomain}
          onClose={() => setStewardModalOpen(false)}
        />
      ) : null}

      <Drawer
        open={Boolean(editDrawerDomainId)}
        onClose={() => setEditDrawerDomainId(null)}
        title="编辑知识域"
        width={680}
        destroyOnHidden
      >
        {editDrawerDomainId ? (
          <ZoneDetailPage
            zoneId={editDrawerDomainId}
            onBack={() => setEditDrawerDomainId(null)}
            onOpenDocument={(docId) => {
              setEditDrawerDomainId(null);
              onOpenDocument(docId);
            }}
          />
        ) : null}
      </Drawer>
    </div>
  );
}
