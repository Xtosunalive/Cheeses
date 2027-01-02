import { MergedSubNavPortal, useIsMergedSubNav } from "@/components/shell/MergedSubNavContext";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { useLibraryActivation } from "@/lib/use-library-activation";
import type {
  ConceptGroupBy,
  ConceptGroupJump,
  ConceptStatusFilter,
  Domain,
} from "@cheeses/shared";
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

export interface GlossaryWorkspaceProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onJumpTarget: (jump: ConceptGroupJump) => void;
  onDomainNameResolved?: (name: string) => void;
  onGoSearch?: () => void;
  onLibraryActivated?: () => void;
  initialScope?: GlossaryScope;
  initialFilters?: Partial<Omit<GlossaryRouteSyncPayload, "scope">>;
  onRouteSync?: (next: GlossaryRouteSyncPayload) => void;
}

type ActiveGlossaryModal =
  | "createDomain"
  | "steward"
  | "conceptTypes"
  | "aliasGlossary"
  | { kind: "editDomain"; id: string }
  | null;

function GlossaryWorkspaceDrawers(p: {
  activeModal: ActiveGlossaryModal;
  onClose: () => void;
  onDomainCreated: (domainId: string) => void;
  activeDomain: Domain | undefined;
  onOpenCertified: (conceptId: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}) {
  const aliasGlossaryOpen = p.activeModal === "aliasGlossary";
  const editDrawerDomainId =
    p.activeModal && typeof p.activeModal === "object" ? p.activeModal.id : null;
  const certifiedConceptsQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    enabled: aliasGlossaryOpen,
    staleTime: 15_000,
  });

  const items = certifiedConceptsQuery.data?.items ?? [];
  const conceptAliases = items
    .filter(
      (i) =>
        i.format_status === "valid" &&
        (i.lifecycle ?? "active") === "active" &&
        i.aliases.length > 0,
    )
    .map(({ id, name, aliases }) => ({ id, name, aliases }));

  return (
    <>
      <CreateZoneModal
        open={p.activeModal === "createDomain"}
        onClose={p.onClose}
        onCreated={(domain) => p.onDomainCreated(domain.id)}
      />
      {p.activeDomain && (
        <StewardAssignModal
          open={p.activeModal === "steward"}
          domain={p.activeDomain}
          onClose={p.onClose}
        />
      )}
      <ConceptTypesDrawer open={p.activeModal === "conceptTypes"} onClose={p.onClose} />
      <AliasGlossaryDrawer
        open={aliasGlossaryOpen}
        onClose={p.onClose}
        existingConceptNames={items.map((item) => item.name)}
        conceptAliases={conceptAliases}
        conceptAliasesLoading={certifiedConceptsQuery.isLoading}
        conceptAliasesFetching={certifiedConceptsQuery.isFetching}
        conceptAliasesError={certifiedConceptsQuery.isError ? certifiedConceptsQuery.error : null}
        onRefreshConcepts={() => void certifiedConceptsQuery.refetch()}
        onOpenConcept={(conceptId) => {
          p.onClose();
          p.onOpenCertified(conceptId);
        }}
      />
      <Drawer
        open={Boolean(editDrawerDomainId)}
        onClose={p.onClose}
        title="编辑知识域"
        width={680}
        destroyOnHidden
      >
        {editDrawerDomainId ? (
          <ZoneDetailPage
            zoneId={editDrawerDomainId}
            onBack={p.onClose}
            onOpenDocument={(docId) => {
              p.onClose();
              p.onOpenDocument(docId);
            }}
          />
        ) : null}
      </Drawer>
    </>
  );
}

function GlossaryDomainContent(p: {
  activeDomain: Domain;
  isOwner: boolean;
  scopeKey: string;
  pendingCount: number;
  initialFilters: GlossaryWorkspaceProps["initialFilters"];
  onAssignStewards: () => void;
  onEditDomain: () => void;
  onGoPending: () => void;
  onFiltersChange: (filters: Omit<GlossaryRouteSyncPayload, "scope">) => void;
  callbacks: Pick<
    GlossaryWorkspaceProps,
    "onOpenCertified" | "onOpenPending" | "onOpenCreateConcept" | "onJumpTarget" | "onOpenDocument"
  >;
}) {
  const [domainTab, setDomainTab] = useState<"concepts" | "assets">("concepts");
  return (
    <>
      <div className="shrink-0 px-6 pt-4">
        <GlossaryDomainHeader
          key={p.activeDomain.id}
          domain={p.activeDomain}
          isOwner={p.isOwner}
          onAssignStewards={p.onAssignStewards}
          onEditDomain={p.onEditDomain}
        />
        <Tabs
          activeKey={domainTab}
          onChange={(key) => setDomainTab(key as "concepts" | "assets")}
          tabBarStyle={{ marginBottom: 0 }}
          items={[
            { key: "concepts", label: <span data-testid="glossary-tab-concepts">概念</span> },
            { key: "assets", label: <span data-testid="glossary-tab-assets">关联资产</span> },
          ]}
        />
      </div>
      {domainTab === "concepts" ? (
        <ConceptsOverview
          key={p.scopeKey}
          embedded
          domainId={p.activeDomain.id}
          {...p.callbacks}
          pendingCount={p.pendingCount}
          scopeLabel={p.activeDomain.name}
          onGoPending={p.onGoPending}
          initialFilters={p.initialFilters}
          onFiltersChange={p.onFiltersChange}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <GlossaryAssetsTab
            domainId={p.activeDomain.id}
            onOpenDocument={p.callbacks.onOpenDocument}
          />
        </div>
      )}
    </>
  );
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
  onGoSearch,
  onLibraryActivated,
  initialScope,
  initialFilters,
  onRouteSync,
}: GlossaryWorkspaceProps) {
  const { token } = theme.useToken();
  const isMergedSubNav = useIsMergedSubNav();
  const { confirmLeaveThrough } = useUnsavedExitGuard();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";
  const { mountDemoLibrary, mountingDemo } = useLibraryActivation({
    onActivated: onLibraryActivated,
  });

  const [scope, setScope] = useState<GlossaryScope>(initialScope ?? { kind: "all" });
  const [activeModal, setActiveModal] = useState<ActiveGlossaryModal>(null);

  useEffect(() => {
    if (initialScope) setScope(initialScope);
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

  const domains = domainsQuery.data?.domains ?? [];
  const activeDomain = useMemo(() => {
    if (scope.kind !== "domain") return undefined;
    return domains.find((d) => d.id === scope.domainId);
  }, [domains, scope]);

  useEffect(() => {
    onDomainNameResolved?.(activeDomain?.name ?? (scope.kind !== "domain" ? "" : ""));
  }, [activeDomain?.name, scope.kind, onDomainNameResolved]);

  const pendingCount = pendingCountQuery.data?.counts.pending ?? 0;
  // 计数未返回前不显示（不拿 0 冒充总数，UI-CHECKLIST #19）
  const allCount = pendingCountQuery.data?.counts.all;

  const [pendingRouteSync, setPendingRouteSync] = useState<GlossaryRouteSyncPayload | null>(null);
  useEffect(() => {
    if (!pendingRouteSync) return;
    setPendingRouteSync(null);
    onRouteSync?.(pendingRouteSync);
  }, [pendingRouteSync, onRouteSync]);

  const handleSelectScope = (next: GlossaryScope) => {
    confirmLeaveThrough(() => {
      setScope(next);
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
      onCreateDomain={() => setActiveModal("createDomain")}
      onOpenConceptTypes={() => setActiveModal("conceptTypes")}
      onOpenAliasGlossary={() => setActiveModal("aliasGlossary")}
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
          <GlossaryDomainContent
            key={activeDomain.id}
            activeDomain={activeDomain}
            isOwner={isOwner}
            scopeKey={scopeKey}
            pendingCount={pendingCount}
            initialFilters={initialFilters}
            onAssignStewards={() => setActiveModal("steward")}
            onEditDomain={() => setActiveModal({ kind: "editDomain", id: activeDomain.id })}
            onGoPending={() => handleSelectScope({ kind: "pending" })}
            onFiltersChange={(filters) => onRouteSync?.({ scope, ...filters })}
            callbacks={{
              onOpenCertified,
              onOpenPending,
              onOpenCreateConcept,
              onJumpTarget,
              onOpenDocument,
            }}
          />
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
            onGoSearch={onGoSearch}
            onTryDemo={onLibraryActivated ? () => void mountDemoLibrary() : undefined}
            tryingDemo={mountingDemo}
            initialFilters={initialFilters}
            onFiltersChange={(filters) => onRouteSync?.({ scope, ...filters })}
          />
        )}
      </div>

      <GlossaryWorkspaceDrawers
        activeModal={activeModal}
        onClose={() => setActiveModal(null)}
        onDomainCreated={(domainId) => {
          setActiveModal(null);
          handleSelectScope({ kind: "domain", domainId });
        }}
        activeDomain={activeDomain}
        onOpenCertified={onOpenCertified}
        onOpenDocument={onOpenDocument}
      />
    </div>
  );
}
