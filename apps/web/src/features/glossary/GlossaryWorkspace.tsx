import { MergedSubNavPortal, useIsMergedSubNav } from "@/components/shell/MergedSubNavContext";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import type { ConceptGroupBy, ConceptGroupJump, ConceptStatusFilter } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Drawer, Tabs, theme } from "antd";
import { useEffect, useMemo, useState } from "react";
import { AliasGlossaryDrawer } from "./AliasGlossaryDrawer";
import { ConceptTypesDrawer } from "./ConceptTypesDrawer";
import { ConceptsOverview } from "./ConceptsOverview";
import { CreateZoneModal } from "./CreateZoneModal";
import { GlossaryAssetsTab } from "./GlossaryAssetsTab";
import { GlossaryDomainHeader } from "./GlossaryDomainHeader";
import { GlossaryDomainSidebar, type GlossaryScope } from "./GlossaryDomainSidebar";
import { PendingTriageView } from "./PendingTriageView";
import { StewardAssignModal } from "./StewardAssignModal";
import { ZoneDetailPage } from "./ZoneDetailPage";

interface GlossaryRouteSyncPayload {
  scope: GlossaryScope;
  status: ConceptStatusFilter;
  tag: string;
  groupBy: ConceptGroupBy;
  q: string;
}

type GlossaryRouteSync = (next: GlossaryRouteSyncPayload) => void;

export interface GlossaryWorkspaceProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onJumpTarget: (jump: ConceptGroupJump) => void;
  onDomainNameResolved?: (name: string) => void;
  initialScope?: GlossaryScope;
  initialFilters?: {
    status?: ConceptStatusFilter;
    tag?: string;
    groupBy?: ConceptGroupBy;
    q?: string;
  };
  onRouteSync?: GlossaryRouteSync;
}

/**
 * 概念库统一工作区（v2.0 M16 / ADR-090）：
 * 左域树（全部概念 / 待我处理 / 自定义知识域）+ 右侧概念列表 / 「待我处理」候选专属视图 /
 * 域工作区（域头 + 概念/关联资产双 Tab）。
 * v3.5 M32（ADR-110 ①）：全库配置抽屉（概念类型 / 别名词典）挂在本层——入口在左侧二级栏底部，
 * 「待我处理」作用域下不渲染概念列表，故不能继续挂在列表工具条里。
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
  const isMergedSubNav = useIsMergedSubNav();
  const { confirmLeaveThrough } = useUnsavedExitGuard();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";

  const [scope, setScope] = useState<GlossaryScope>(initialScope ?? { kind: "all" });
  const [domainTab, setDomainTab] = useState<"concepts" | "assets">("concepts");
  const [createDomainOpen, setCreateDomainOpen] = useState(false);
  const [stewardModalOpen, setStewardModalOpen] = useState(false);
  const [editDrawerDomainId, setEditDrawerDomainId] = useState<string | null>(null);
  const [conceptTypesOpen, setConceptTypesOpen] = useState(false);
  const [aliasGlossaryOpen, setAliasGlossaryOpen] = useState(false);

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

  // 用于左树「待我处理」角标计数与「全部概念」裸数字总数（计数不受 status 筛选影响，零新增请求）
  const pendingCountQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "pending" }),
    queryFn: () => apiClient.listConcepts({ status: "pending" }),
    staleTime: 15_000,
  });

  const certifiedConceptsQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    enabled: aliasGlossaryOpen,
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

  const pendingCount = pendingCountQuery.data?.counts.pending ?? 0;
  // 计数未返回前不显示（不拿 0 冒充总数，UI-CHECKLIST #19）
  const allCount = pendingCountQuery.data?.counts.all;

  // 侧栏切换作用域经离开守卫确认后执行（UI-CHECKLIST #21：域头说明内联编辑有未保存改动时先确认）；
  // 路由回写推迟到提交之后——已卸载的编辑态此时已注销脏会话，守卫不会对同一次切换二次确认。
  const [pendingRouteSync, setPendingRouteSync] = useState<GlossaryRouteSyncPayload | null>(null);
  useEffect(() => {
    if (!pendingRouteSync) return;
    setPendingRouteSync(null);
    onRouteSync?.(pendingRouteSync);
  }, [pendingRouteSync, onRouteSync]);

  const handleSelectScope = (next: GlossaryScope) => {
    confirmLeaveThrough(() => {
      setScope(next);
      setDomainTab("concepts");
      setPendingRouteSync({
        scope: next,
        status: next.kind === "pending" ? "pending" : "all",
        tag: initialFilters?.tag ?? "",
        groupBy: initialFilters?.groupBy ?? "domain",
        q: initialFilters?.q ?? "",
      });
    });
  };

  const scopeKey = scope.kind === "domain" ? `domain:${scope.domainId}` : `scope:${scope.kind}`;
  const pageTitle =
    scope.kind === "domain" && activeDomain
      ? `概念库 / ${activeDomain.name}`
      : scope.kind === "pending"
        ? "概念库 / 待我处理"
        : "概念库";

  const domainSidebar = (
    <GlossaryDomainSidebar
      embedded={isMergedSubNav}
      domains={domains}
      scope={scope}
      pendingCount={pendingCount}
      allCount={allCount}
      isOwner={isOwner}
      onSelectScope={handleSelectScope}
      onCreateDomain={() => setCreateDomainOpen(true)}
      onOpenConceptTypes={() => setConceptTypesOpen(true)}
      onOpenAliasGlossary={() => setAliasGlossaryOpen(true)}
    />
  );

  return (
    <div
      className="flex h-full min-h-0 w-full flex-1 overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="glossary-workspace"
    >
      <SemanticPageTitle title={pageTitle} />

      <MergedSubNavPortal fallback={domainSidebar}>{domainSidebar}</MergedSubNavPortal>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {scope.kind === "domain" && activeDomain ? (
          <>
            <div className="shrink-0 px-6 pt-4">
              <GlossaryDomainHeader
                key={activeDomain.id}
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
                onOpenDocument={onOpenDocument}
                pendingCount={pendingCount}
                scopeLabel={activeDomain.name}
                onGoPending={() => handleSelectScope({ kind: "pending" })}
                initialFilters={initialFilters}
                onFiltersChange={(filters) => onRouteSync?.({ scope, ...filters })}
              />
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                <GlossaryAssetsTab domainId={activeDomain.id} onOpenDocument={onOpenDocument} />
              </div>
            )}
          </>
        ) : scope.kind === "pending" ? (
          // ADR-095 ③：「待我处理」为候选专属视图（撤「未归域」入口，未归域候选并入本视图）
          <PendingTriageView
            key={scopeKey}
            initialQuery={initialFilters?.q}
            onSearchChange={(q) =>
              onRouteSync?.({ scope, status: "pending", tag: "", groupBy: "domain", q })
            }
            onOpenPending={onOpenPending}
            onOpenConcept={onOpenCertified}
          />
        ) : (
          <ConceptsOverview
            key={scopeKey}
            embedded
            onOpenCertified={onOpenCertified}
            onOpenPending={onOpenPending}
            onOpenCreateConcept={onOpenCreateConcept}
            onJumpTarget={onJumpTarget}
            onOpenDocument={onOpenDocument}
            pendingCount={pendingCount}
            onGoPending={() => handleSelectScope({ kind: "pending" })}
            initialFilters={initialFilters}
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

      <ConceptTypesDrawer open={conceptTypesOpen} onClose={() => setConceptTypesOpen(false)} />
      <AliasGlossaryDrawer
        open={aliasGlossaryOpen}
        onClose={() => setAliasGlossaryOpen(false)}
        existingConceptNames={certifiedConceptsQuery.data?.items.map((item) => item.name)}
        conceptAliases={certifiedConceptsQuery.data?.items
          .filter(
            (item) =>
              item.format_status === "valid" &&
              (item.lifecycle ?? "active") === "active" &&
              item.aliases.length > 0,
          )
          .map((item) => ({ id: item.id, name: item.name, aliases: item.aliases }))}
        conceptAliasesLoading={certifiedConceptsQuery.isLoading}
        conceptAliasesFetching={certifiedConceptsQuery.isFetching}
        conceptAliasesError={certifiedConceptsQuery.isError ? certifiedConceptsQuery.error : null}
        onRefreshConcepts={() => void certifiedConceptsQuery.refetch()}
        onOpenConcept={(conceptId) => {
          setAliasGlossaryOpen(false);
          onOpenCertified(conceptId);
        }}
      />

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
