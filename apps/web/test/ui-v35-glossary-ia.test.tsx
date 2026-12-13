// @vitest-environment happy-dom
import { resolveConceptEmptyVariant } from "@/features/glossary/ConceptEmptyState";
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import { GlossaryAssistEntry } from "@/features/glossary/GlossaryAssistEntry";
import { GlossaryWorkspace } from "@/features/glossary/GlossaryWorkspace";
import { apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import type {
  AuthStatusResponse,
  ConceptCard,
  ConceptStatusFilter,
  ConceptTypeDef,
  Domain,
  ListConceptsResponse,
  ListDomainsResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

/**
 * v3.5 M32（ADR-110）概念库信息架构收敛——单测层验收：验 1 / 2 / 3 / 5 / 6 / 7。
 * 浏览器级闭环（真实全栈、浅/深双主题）见 tests/e2e/m16-glossary-ia.spec.ts 与 m23 / m24 / m25。
 */

vi.mock("@/lib/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  apiClient: {
    getAuthStatus: vi.fn(),
    listDomains: vi.fn(),
    updateDomain: vi.fn(),
    putDomainStewards: vi.fn(),
    getDomainAssetsTree: vi.fn(),
    listConcepts: vi.fn(),
    listConceptTypes: vi.fn(),
    listAliasGlossary: vi.fn(),
    listOrgUsers: vi.fn(),
    listPendingRelations: vi.fn(),
    fetchCleanupList: vi.fn(),
    scanDedupeCandidates: vi.fn(),
    fetchRelationSuggestions: vi.fn(),
  },
}));

const PREF_KEY = "cheeses.glossary.groupBy";
const SCANNED_AT = "2026-12-13T00:00:00Z";
let storedDomains: ListDomainsResponse;

const OWNER_AUTH: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: false,
  account: { account_id: "acc-owner", username: "owner", system_role: "owner" },
  user: { user_id: "u-owner", name: "负责人", department_id: null, role_title: "Owner", email: "" },
  steward_domain_ids: [],
};

const CONTRIBUTOR_AUTH: AuthStatusResponse = {
  ...OWNER_AUTH,
  account: { account_id: "acc-contrib", username: "alice", system_role: "contributor" },
  user: { user_id: "u-alice", name: "成员甲", department_id: null, role_title: "Dev", email: "" },
};

const CONCEPT_TYPES: ConceptTypeDef[] = [
  { key: "algorithm", label: "算法", description: "计算步骤", suggested_property_keys: [] },
  { key: "system", label: "系统组件", description: "基础设施组件", suggested_property_keys: [] },
];

const DOMAIN_ENG = {
  id: "dom-eng",
  name: "工程笔记",
  description: "软件工程与架构规范",
  color: "violet",
  match_tags: [],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
  steward_user_ids: ["u-bob"],
} satisfies Domain;

const DOMAIN_EMPTY = {
  id: "dom-empty",
  name: "空域",
  description: "",
  color: "teal",
  match_tags: [],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
} satisfies Domain;

const DOMAINS: ListDomainsResponse = {
  domains: [
    DOMAIN_ENG,
    DOMAIN_EMPTY,
    {
      id: DEFAULT_DOMAIN_ID,
      name: "默认知识域",
      description: "",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
  ],
  ontology_version: 2,
};

function makeCard(base: { id: string; name: string } & Partial<ConceptCard>): ConceptCard {
  const { id, name, ...overrides } = base;
  return {
    id,
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points_preview: ["要点"],
    tags: [],
    certification: "certified",
    format_status: "valid",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 0,
    note_path: `concepts/${id}.md`,
    ...overrides,
  };
}

const KAFKA = makeCard({
  id: "c-kafka",
  name: "Apache Kafka",
  domain_ids: ["dom-eng"],
  type: "system",
});
const RAFT = makeCard({ id: "c-raft", name: "Raft", domain_ids: ["dom-eng"], type: "algorithm" });
const LEGACY = makeCard({ id: "c-legacy", name: "旧概念", domain_ids: ["dom-eng"] });
const PENDING_1 = makeCard({
  id: "p-1",
  name: "待确认甲",
  certification: "pending",
  pending_key: "pk-1",
});
const PENDING_2 = makeCard({
  id: "p-2",
  name: "待确认乙",
  certification: "pending",
  pending_key: "pk-2",
});
const CERTIFIED = [KAFKA, RAFT, LEGACY];

// 计数一律不受 status / tag / q 影响（与服务端口径一致）：全库 5 个 = 3 已确认 + 2 待确认
const COUNTS = { all: 5, pending: 2, certified: 3, invalid: 0 };

function listResponse(
  items: ConceptCard[],
  counts: ListConceptsResponse["counts"] = COUNTS,
): ListConceptsResponse {
  return { items, groups: [], counts, tags: [] };
}

const EMPTY_RESPONSE = listResponse([], { all: 0, pending: 0, certified: 0, invalid: 0 });
const STATUS_ALL: ConceptStatusFilter = "all";

function Harness({ children }: { children: ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    </AntApp>
  );
}

function renderWorkspace(onRouteSync = vi.fn()) {
  render(
    <Harness>
      <GlossaryWorkspace
        onOpenCertified={vi.fn()}
        onOpenPending={vi.fn()}
        onOpenCreateConcept={vi.fn()}
        onOpenDocument={vi.fn()}
        onJumpTarget={vi.fn()}
        onRouteSync={onRouteSync}
      />
    </Harness>,
  );
  return onRouteSync;
}

function renderOverview(props?: Partial<ComponentProps<typeof ConceptsOverview>>) {
  const onFiltersChange = vi.fn();
  render(
    <Harness>
      <ConceptsOverview
        onOpenCertified={vi.fn()}
        onOpenPending={vi.fn()}
        onOpenCreateConcept={vi.fn()}
        onJumpTarget={vi.fn()}
        onFiltersChange={onFiltersChange}
        {...props}
      />
    </Harness>,
  );
  return { onFiltersChange };
}

function renderAssistEntry(domainId?: string) {
  render(
    <Harness>
      <GlossaryAssistEntry domainId={domainId} onOpenCertified={vi.fn()} />
    </Harness>,
  );
}

async function openGroupMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("concept-group-switcher"));
  return screen.findByRole("menu");
}

const menuItemNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim());

function findDomainItem(id: string): HTMLElement {
  const item = screen
    .getAllByTestId("glossary-domain-item")
    .find((el) => el.getAttribute("data-domain-id") === id);
  if (!item) throw new Error(`domain item ${id} not rendered`);
  return item;
}

async function openDomain(user: ReturnType<typeof userEvent.setup>, id: string) {
  await waitFor(() => findDomainItem(id));
  await user.click(findDomainItem(id));
  return screen.findByTestId("glossary-domain-header");
}

const listCalls = () => vi.mocked(apiClient.listConcepts).mock.calls.map(([query]) => query);

describe("v3.5 M32 概念库信息架构收敛（ADR-110）", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(OWNER_AUTH);
    // 域清单模拟服务端真身：保存成功后重取即返回新说明
    storedDomains = DOMAINS;
    vi.mocked(apiClient.listDomains).mockImplementation(async () => storedDomains);
    vi.mocked(apiClient.updateDomain).mockImplementation(async (id, payload) => {
      const current = storedDomains.domains.find((domain) => domain.id === id);
      if (!current) throw new Error(`domain ${id} not found`);
      const domain = { ...current, ...payload };
      storedDomains = {
        domains: storedDomains.domains.map((item) => (item.id === id ? domain : item)),
        ontology_version: storedDomains.ontology_version + 1,
      };
      return { domain, ontology_version: storedDomains.ontology_version };
    });
    vi.mocked(apiClient.listOrgUsers).mockResolvedValue({ users: [], accounts: [] });
    vi.mocked(apiClient.listPendingRelations).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: CONCEPT_TYPES,
      ontology_version: 2,
    });
    vi.mocked(apiClient.listAliasGlossary).mockResolvedValue({ items: [], ontology_version: 1 });
    vi.mocked(apiClient.fetchCleanupList).mockResolvedValue({
      items: [],
      total: 7,
      scanned_at: SCANNED_AT,
    });
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue({
      items: [],
      total: 0,
      ambiguous_count: 0,
      scanned_at: SCANNED_AT,
    });
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue({
      items: [],
      total: 0,
      allowed_relation_types: [],
      scanned_at: SCANNED_AT,
    });
    vi.mocked(apiClient.listConcepts).mockImplementation(async (query) => {
      if (query?.domain_id === "dom-empty") return EMPTY_RESPONSE;
      // 搜索词不命中任何概念（计数不受 q 影响）
      if (query?.q) return listResponse([]);
      // ADR-095：待确认候选不随自定义域出现——自定义域「待确认」页签恒空
      if (query?.domain_id === "dom-eng" && query.status === "pending") {
        return listResponse([], { all: 3, pending: 0, certified: 3, invalid: 0 });
      }
      if (query?.status === "pending") return listResponse([PENDING_1, PENDING_2]);
      return listResponse(CERTIFIED);
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  describe("验 1 / 验 6：库级配置入口下沉与侧栏分组计数", () => {
    it("侧栏出「全局视图」分组标题与裸数字「知识域 N」；「全部概念」计数与列表总数同源且零新增请求", async () => {
      renderWorkspace();

      const count = await screen.findByTestId("glossary-all-count");
      expect(count.textContent).toBe("5");
      expect(screen.getByText("全局视图")).toBeTruthy();
      // 自定义 2 个 + 默认知识域 = 3
      expect(screen.getByText("知识域 3")).toBeTruthy();
      expect(screen.queryByText(/知识域（\d+）/)).toBeNull();

      // 与「全部」页签计数同源（同一个全库总数）
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: /全部/ }).textContent).toContain("5"),
      );
      // 计数复用工作区既有的待确认计数查询：status=pending 的请求只有那一次，没有为计数新增请求
      await waitFor(() => expect(listCalls().some((q) => q?.status === STATUS_ALL)).toBe(true));
      const statuses = listCalls().map((q) => q?.status);
      expect(statuses.filter((status) => status === "pending")).toHaveLength(1);
      expect([...new Set(statuses)].sort()).toEqual(["all", "pending"]);
    });

    it("概念类型 / 别名词典入口在左侧二级栏底部，三个作用域下都能打开抽屉；工具条不再出现这两个入口", async () => {
      const user = userEvent.setup();

      // 全部概念
      renderWorkspace();
      await screen.findByTestId("glossary-tree-all");
      const overview = await screen.findByTestId("concepts-overview");
      expect(within(overview).queryByTestId("btn-open-concept-types-drawer")).toBeNull();
      expect(within(overview).queryByTestId("btn-open-alias-glossary-drawer")).toBeNull();
      const config = screen.getByTestId("glossary-library-config");
      await user.click(within(config).getByTestId("btn-open-concept-types-drawer"));
      expect(await screen.findByTestId("concept-types-drawer")).toBeTruthy();
      expect(apiClient.listConceptTypes).toHaveBeenCalled();

      // 具体知识域
      cleanup();
      flushModalMotion();
      renderWorkspace();
      await openDomain(user, "dom-eng");
      await user.click(screen.getByTestId("btn-open-alias-glossary-drawer"));
      expect(await screen.findByTestId("alias-glossary-drawer")).toBeTruthy();
      expect(apiClient.listAliasGlossary).toHaveBeenCalled();

      // 待我处理（该视图不渲染概念列表，抽屉挂在工作区层故同样可达）
      cleanup();
      flushModalMotion();
      renderWorkspace();
      await user.click(await screen.findByTestId("glossary-tree-pending"));
      expect(await screen.findByTestId("pending-triage-view")).toBeTruthy();
      expect(screen.queryByTestId("concepts-overview")).toBeNull();
      await user.click(screen.getByTestId("btn-open-concept-types-drawer"));
      expect(await screen.findByTestId("concept-types-drawer")).toBeTruthy();
    });
  });

  describe("验 2：工具栏「治理 ▾」", () => {
    it("折叠态 0 角标；进页面与展开菜单均不触发去重 / 建图扫描；清理清单计数仅在菜单展开时查询", async () => {
      const user = userEvent.setup();
      renderAssistEntry();

      const trigger = screen.getByTestId("btn-open-governance-menu");
      expect(trigger.querySelector(".ant-badge")).toBeNull();
      expect(apiClient.fetchCleanupList).not.toHaveBeenCalled();
      expect(apiClient.scanDedupeCandidates).not.toHaveBeenCalled();
      expect(apiClient.fetchRelationSuggestions).not.toHaveBeenCalled();

      await user.click(trigger);
      expect((await screen.findByTestId("governance-cleanup-count")).textContent).toBe("7");
      await waitFor(() => expect(apiClient.fetchCleanupList).toHaveBeenCalledTimes(1));
      expect(apiClient.scanDedupeCandidates).not.toHaveBeenCalled();
      expect(apiClient.fetchRelationSuggestions).not.toHaveBeenCalled();

      // 计数与清理清单抽屉共用同一查询缓存键
      expect(vi.mocked(apiClient.fetchCleanupList).mock.calls).toHaveLength(1);

      // 去重仍只在点开面板时扫描
      await user.click(screen.getByTestId("btn-open-dedupe-drawer"));
      expect(await screen.findByTestId("dedupe-drawer")).toBeTruthy();
      await waitFor(() => expect(apiClient.scanDedupeCandidates).toHaveBeenCalledTimes(1));
      expect(apiClient.fetchRelationSuggestions).not.toHaveBeenCalled();
    });

    it("域内菜单行标「按需扫描 / 当前域」，清理清单标「全库」加计数；全部概念下不标作用域；文案无算法表述", async () => {
      const user = userEvent.setup();
      renderAssistEntry("dom-eng");
      await user.click(screen.getByTestId("btn-open-governance-menu"));
      const menu = await screen.findByRole("menu");
      expect(within(menu).getAllByText("按需扫描")).toHaveLength(2);
      expect(within(menu).getAllByText("当前域")).toHaveLength(2);
      expect(within(menu).getAllByText("全库")).toHaveLength(1);
      expect(within(menu).getByTestId("governance-cleanup-count").textContent).toBe("7");
      expect(menu.textContent).not.toMatch(/智能|向量|置信度|相似度/);

      cleanup();
      renderAssistEntry();
      await user.click(screen.getByTestId("btn-open-governance-menu"));
      const globalMenu = await screen.findByRole("menu");
      expect(within(globalMenu).getAllByText("按需扫描")).toHaveLength(2);
      expect(within(globalMenu).queryByText("当前域")).toBeNull();
      expect(within(globalMenu).queryByText("全库")).toBeNull();
    });

    it("清理清单请求失败时不显示数字（不伪装 0）", async () => {
      vi.mocked(apiClient.fetchCleanupList).mockRejectedValue(new Error("网络异常"));
      const user = userEvent.setup();
      renderAssistEntry();

      await user.click(screen.getByTestId("btn-open-governance-menu"));
      await screen.findByTestId("btn-open-cleanup-drawer");
      await waitFor(() => expect(apiClient.fetchCleanupList).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(vi.mocked(apiClient.fetchCleanupList).mock.results[0]?.value).rejects.toThrow(),
      );
      expect(screen.queryByTestId("governance-cleanup-count")).toBeNull();
    });
  });

  describe("验 3：域内分组视角与偏好记忆", () => {
    it("域内隐藏「按知识域」、默认「按概念类型」；类型清单返回前不发列表请求；自动默认不写偏好也不回写路由", async () => {
      let resolveTypes: (value: { items: ConceptTypeDef[]; ontology_version: number }) => void =
        () => undefined;
      vi.mocked(apiClient.listConceptTypes).mockReturnValue(
        new Promise((resolve) => {
          resolveTypes = resolve;
        }),
      );
      const user = userEvent.setup();
      const { onFiltersChange } = renderOverview({ domainId: "dom-eng" });

      expect(apiClient.listConcepts).not.toHaveBeenCalled();
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按概念类型");
      // 门控期按「加载中」呈现：绝不把尚未取回的列表渲染成真空空态（UI-CHECKLIST #19）
      expect(screen.getByTestId("concept-list-loading")).toBeTruthy();
      expect(screen.queryByTestId("concept-empty-vacant")).toBeNull();
      expect(screen.queryByTestId("btn-empty-create-concept")).toBeNull();

      resolveTypes({ items: CONCEPT_TYPES, ontology_version: 2 });
      await screen.findByTestId("concept-group-grid");
      expect(listCalls().every((query) => query?.group_by === undefined)).toBe(true);
      expect(listCalls().some((query) => query?.domain_id === "dom-eng")).toBe(true);
      expect(screen.getByTestId("concept-group-grid").getAttribute("data-group-by")).toBe("type");
      expect(window.localStorage.getItem(PREF_KEY)).toBeNull();
      expect(onFiltersChange).not.toHaveBeenCalled();

      const menu = await openGroupMenu(user);
      expect(menuItemNames(menu)).toEqual(["按概念类型", "按目录", "按文件", "按生命周期"]);
    });

    it("未注册概念类型且未手选时自动退「按目录」（兜底值不写偏好、不回写路由），手选后偏好压过兜底", async () => {
      vi.mocked(apiClient.listConceptTypes).mockResolvedValue({ items: [], ontology_version: 1 });
      const user = userEvent.setup();
      const { onFiltersChange } = renderOverview({ domainId: "dom-eng" });

      await waitFor(() =>
        expect(apiClient.listConcepts).toHaveBeenCalledWith(
          expect.objectContaining({ domain_id: "dom-eng", group_by: "dir" }),
        ),
      );
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按目录");
      expect(window.localStorage.getItem(PREF_KEY)).toBeNull();
      expect(onFiltersChange).not.toHaveBeenCalled();

      const menu = await openGroupMenu(user);
      await user.click(within(menu).getByRole("menuitem", { name: "按概念类型" }));
      expect(window.localStorage.getItem(PREF_KEY)).toBe("type");
      // 本地维度回写路由时归一为 domain（路由白名单只认 domain / dir / file）
      expect(onFiltersChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: STATUS_ALL, tag: "", q: "", groupBy: "domain" }),
      );
      expect((await screen.findByTestId("concept-group-grid")).getAttribute("data-group-by")).toBe(
        "type",
      );
    });

    it("类型清单请求失败时按未注册降级：域内退「按目录」，列表照常加载而非一直转圈，不写偏好也不回写路由", async () => {
      vi.mocked(apiClient.listConceptTypes).mockRejectedValue(new Error("网络异常"));
      const { onFiltersChange } = renderOverview({ domainId: "dom-eng" });

      await waitFor(() =>
        expect(apiClient.listConcepts).toHaveBeenCalledWith(
          expect.objectContaining({ domain_id: "dom-eng", group_by: "dir" }),
        ),
      );
      // 失败被类型查询吞成空清单后门控必须放开：列表不得停在加载态（UI-CHECKLIST #19）
      await waitFor(() => expect(screen.queryByTestId("concept-list-loading")).toBeNull());
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按目录");
      expect(window.localStorage.getItem(PREF_KEY)).toBeNull();
      expect(onFiltersChange).not.toHaveBeenCalled();
    });

    it("手选视角记入浏览器本地偏好并在重新挂载后保留；URL group_by 优先；域内不可用的记忆值回落默认且不被覆盖", async () => {
      const user = userEvent.setup();
      renderOverview({ domainId: "dom-eng" });
      await screen.findByTestId("concept-group-grid");

      const menu = await openGroupMenu(user);
      await user.click(within(menu).getByRole("menuitem", { name: "按生命周期" }));
      expect(window.localStorage.getItem(PREF_KEY)).toBe("lifecycle");
      cleanup();

      renderOverview({ domainId: "dom-eng" });
      await screen.findByTestId("concept-group-grid");
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按生命周期");
      cleanup();

      // URL 明确指定时优先于本地偏好
      renderOverview({ domainId: "dom-eng", initialFilters: { groupBy: "dir" } });
      await waitFor(() =>
        expect(listCalls().some((query) => query?.group_by === "dir")).toBe(true),
      );
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按目录");
      cleanup();

      // 记忆值「按知识域」在域内不可用：回落域内默认，记忆原样保留
      window.localStorage.setItem(PREF_KEY, "domain");
      renderOverview({ domainId: "dom-eng" });
      await screen.findByTestId("concept-group-grid");
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按概念类型");
      expect(window.localStorage.getItem(PREF_KEY)).toBe("domain");
    });

    it("「全部概念」维持 5 个视角，默认「按知识域」", async () => {
      const user = userEvent.setup();
      renderOverview();
      await screen.findByTestId("concept-group-grid");
      expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按知识域");
      const menu = await openGroupMenu(user);
      expect(menuItemNames(menu)).toEqual([
        "按知识域",
        "按目录",
        "按文件",
        "按概念类型",
        "按生命周期",
      ]);
    });
  });

  describe("验 7：空状态语义与行动闭环", () => {
    it("空态推导严格区分真空 / 筛选无结果 / 自定义域待确认另页处理", () => {
      const base = {
        totalCount: 5,
        status: STATUS_ALL,
        hasTag: false,
        hasQuery: false,
        inCustomDomain: false,
      };
      expect(resolveConceptEmptyVariant({ ...base, totalCount: 0 })).toBe("vacant");
      expect(resolveConceptEmptyVariant({ ...base, totalCount: 0, inCustomDomain: true })).toBe(
        "vacant",
      );
      expect(resolveConceptEmptyVariant({ ...base, hasQuery: true })).toBe("filtered");
      expect(resolveConceptEmptyVariant({ ...base, hasTag: true })).toBe("filtered");
      expect(resolveConceptEmptyVariant({ ...base, totalCount: 0, status: "certified" })).toBe(
        "filtered",
      );
      expect(
        resolveConceptEmptyVariant({
          ...base,
          status: "pending",
          inCustomDomain: true,
        }),
      ).toBe("pending-elsewhere");
    });

    it("真空态给出「新建概念」与（有候选时）「去待我处理」，组卡与表格两种形态一致", async () => {
      const user = userEvent.setup();
      const onOpenCreateConcept = vi.fn();
      const onGoPending = vi.fn();
      renderOverview({
        domainId: "dom-empty",
        scopeLabel: "空域",
        pendingCount: 2,
        onGoPending,
        onOpenCreateConcept,
      });

      const vacant = await screen.findByTestId("concept-empty-vacant");
      expect(vacant.textContent).toContain("「空域」暂无概念");
      expect(screen.queryByTestId("btn-empty-reset-filters")).toBeNull();
      await user.click(screen.getByTestId("btn-empty-create-concept"));
      expect(onOpenCreateConcept).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId("btn-empty-go-pending"));
      expect(onGoPending).toHaveBeenCalledTimes(1);

      await user.click(within(screen.getByTestId("concept-view-switch")).getByText("表格"));
      expect((await screen.findByTestId("concept-empty-vacant")).textContent).toContain(
        "「空域」暂无概念",
      );
      expect(screen.getByTestId("btn-empty-create-concept")).toBeTruthy();
      expect(screen.getByTestId("btn-empty-go-pending")).toBeTruthy();
    });

    it("无待确认候选时真空态不出现「去待我处理」；「全部概念」下文案为「概念库暂无概念」", async () => {
      renderOverview({ domainId: "dom-empty", scopeLabel: "空域" });
      const vacant = await screen.findByTestId("concept-empty-vacant");
      expect(vacant.textContent).toContain("「空域」暂无概念");
      expect(screen.queryByTestId("btn-empty-go-pending")).toBeNull();

      cleanup();
      vi.mocked(apiClient.listConcepts).mockResolvedValue(EMPTY_RESPONSE);
      renderOverview();
      expect((await screen.findByTestId("concept-empty-vacant")).textContent).toContain(
        "概念库暂无概念",
      );
      expect(screen.getByTestId("btn-empty-create-concept")).toBeTruthy();
    });

    it("筛选无结果维持「重置筛选」，点击后清空筛选条件", async () => {
      const user = userEvent.setup();
      renderOverview();
      await screen.findByTestId("concept-group-grid");

      await user.type(screen.getByTestId("concept-search-input"), "zzz不存在的词条");
      const filtered = await screen.findByTestId("concept-empty-filtered");
      expect(filtered.textContent).toContain("没有符合当前筛选条件的概念");
      expect(screen.queryByTestId("btn-empty-create-concept")).toBeNull();

      await user.click(screen.getByTestId("btn-empty-reset-filters"));
      await waitFor(() =>
        expect((screen.getByTestId("concept-search-input") as HTMLInputElement).value).toBe(""),
      );
      await screen.findByTestId("concept-group-grid");
    });

    it("紧凑列表形态（「格式异常」页签）无命中时同为筛选空态：出「重置筛选」而不出「新建概念」", async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.listConcepts).mockImplementation(async (query) =>
        query?.status === "invalid" ? listResponse([], COUNTS) : listResponse(CERTIFIED),
      );
      renderOverview();
      await screen.findByTestId("concept-group-grid");

      await user.click(screen.getByRole("tab", { name: /格式异常/ }));
      const filtered = await screen.findByTestId("concept-empty-filtered");
      expect(filtered.textContent).toContain("没有符合当前筛选条件的概念");
      expect(screen.queryByTestId("btn-empty-create-concept")).toBeNull();

      await user.click(screen.getByTestId("btn-empty-reset-filters"));
      await screen.findByTestId("concept-group-grid");

      // 切到表格形态再核一遍：三种列表形态共用同一空态推导
      await user.click(screen.getByRole("tab", { name: /格式异常/ }));
      await user.click(within(screen.getByTestId("concept-view-switch")).getByText("表格"));
      expect((await screen.findByTestId("concept-empty-filtered")).textContent).toContain(
        "没有符合当前筛选条件的概念",
      );
      expect(screen.queryByTestId("btn-empty-create-concept")).toBeNull();
    });

    it("自定义域「待确认」页签恒空时指向「待我处理」，不再提示重置筛选", async () => {
      const user = userEvent.setup();
      const onGoPending = vi.fn();
      renderOverview({ domainId: "dom-eng", scopeLabel: "工程笔记", pendingCount: 2, onGoPending });
      await screen.findByTestId("concept-group-grid");

      await user.click(screen.getByRole("tab", { name: /待确认/ }));
      const empty = await screen.findByTestId("concept-empty-pending-elsewhere");
      expect(empty.textContent).toContain("待确认候选统一在「待我处理」处理");
      expect(screen.queryByTestId("btn-empty-reset-filters")).toBeNull();
      await user.click(screen.getByTestId("btn-empty-go-pending"));
      expect(onGoPending).toHaveBeenCalledTimes(1);
    });
  });

  describe("验 5：域说明原地内联编辑", () => {
    async function startEditing(user: ReturnType<typeof userEvent.setup>, text: string) {
      await openDomain(user, "dom-eng");
      await user.click(await screen.findByTestId("domain-description-text"));
      const input = screen.getByTestId("domain-description-input");
      await user.clear(input);
      await user.type(input, text);
      return input as HTMLInputElement;
    }

    it("Owner 保存走 PATCH /api/domains/:id（只提交 description），成功后刷新并出统一 Toast", async () => {
      const user = userEvent.setup();
      renderWorkspace();
      await startEditing(user, "新的域说明");

      await user.click(screen.getByTestId("btn-save-domain-description"));
      await waitFor(() =>
        expect(apiClient.updateDomain).toHaveBeenCalledWith("dom-eng", {
          description: "新的域说明",
        }),
      );
      expect(await screen.findByText("已保存知识域说明")).toBeTruthy();
      await waitFor(() =>
        expect(screen.getByTestId("domain-description-text").textContent).toBe("新的域说明"),
      );
    });

    it("保存失败时提示并保留编辑态与草稿，原内容不被改写，原样重试即可成功（失败零副作用）", async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.updateDomain).mockRejectedValueOnce(new Error("500"));
      renderWorkspace();
      await startEditing(user, "第一次失败的草稿");

      await user.click(screen.getByTestId("btn-save-domain-description"));
      expect(await screen.findByText("知识域说明保存失败，请重试")).toBeTruthy();
      expect((screen.getByTestId("domain-description-input") as HTMLInputElement).value).toBe(
        "第一次失败的草稿",
      );
      expect(screen.queryByTestId("domain-description-text")).toBeNull();
      // 失败零副作用：域清单真身仍是原说明，且只发过这一次写请求
      expect(storedDomains.domains.find((domain) => domain.id === "dom-eng")?.description).toBe(
        "软件工程与架构规范",
      );
      expect(apiClient.updateDomain).toHaveBeenCalledTimes(1);

      // 原样重试走同一写通道：成功后退出编辑态并显示新说明
      await user.click(screen.getByTestId("btn-save-domain-description"));
      expect(await screen.findByText("已保存知识域说明")).toBeTruthy();
      await waitFor(() =>
        expect(screen.getByTestId("domain-description-text").textContent).toBe("第一次失败的草稿"),
      );
      expect(apiClient.updateDomain).toHaveBeenCalledTimes(2);
    });

    it("保存失败后可「取消」放弃草稿，回到原说明", async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.updateDomain).mockRejectedValueOnce(new Error("500"));
      renderWorkspace();
      await startEditing(user, "放弃的草稿");
      await user.click(screen.getByTestId("btn-save-domain-description"));
      await screen.findByText("知识域说明保存失败，请重试");

      await user.click(screen.getByTestId("btn-cancel-domain-description"));
      expect(screen.queryByTestId("domain-description-input")).toBeNull();
      expect(screen.getByTestId("domain-description-text").textContent).toBe("软件工程与架构规范");
    });

    it("「取消」放弃草稿；无改动时点保存直接退出编辑，不发请求", async () => {
      const user = userEvent.setup();
      renderWorkspace();
      await startEditing(user, "草稿");
      await user.click(screen.getByTestId("btn-cancel-domain-description"));
      expect(screen.queryByTestId("domain-description-input")).toBeNull();
      expect(screen.getByTestId("domain-description-text").textContent).toBe("软件工程与架构规范");
      expect(apiClient.updateDomain).not.toHaveBeenCalled();

      await user.click(screen.getByTestId("domain-description-text"));
      await user.click(screen.getByTestId("btn-save-domain-description"));
      expect(screen.queryByTestId("domain-description-input")).toBeNull();
      expect(apiClient.updateDomain).not.toHaveBeenCalled();
    });

    it("空描述：Owner 见「添加说明」入口并可补写；不再出现「暂无知识域描述」占位", async () => {
      const user = userEvent.setup();
      renderWorkspace();
      await openDomain(user, "dom-empty");

      expect(screen.queryByText("暂无知识域描述")).toBeNull();
      await user.click(screen.getByTestId("btn-add-domain-description"));
      const input = screen.getByTestId("domain-description-input");
      await user.type(input, "补写的说明");
      await user.click(screen.getByTestId("btn-save-domain-description"));
      await waitFor(() =>
        expect(apiClient.updateDomain).toHaveBeenCalledWith("dom-empty", {
          description: "补写的说明",
        }),
      );
    });

    it("非 Owner 只读：无「添加说明」入口，点说明不进入编辑", async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.getAuthStatus).mockResolvedValue(CONTRIBUTOR_AUTH);
      renderWorkspace();
      await openDomain(user, "dom-empty");
      expect(screen.queryByTestId("btn-add-domain-description")).toBeNull();
      expect(screen.queryByTestId("domain-description-text")).toBeNull();

      await openDomain(user, "dom-eng");
      await user.click(await screen.findByTestId("domain-description-text"));
      expect(screen.queryByTestId("domain-description-input")).toBeNull();
      expect(screen.queryByTestId("btn-edit-domain")).toBeNull();
      expect(apiClient.updateDomain).not.toHaveBeenCalled();
    });

    it("有未保存改动时切换作用域先确认；确认后切换且不二次确认，路由只回写一次（检查单 #21）", async () => {
      const user = userEvent.setup();
      const onRouteSync = renderWorkspace();
      await startEditing(user, "未保存的改动");

      // 留在本页：作用域不变、草稿仍在
      await user.click(findDomainItem("dom-empty"));
      await user.click(await screen.findByRole("button", { name: "留在本页继续编辑" }));
      flushModalMotion();
      await waitFor(() => expect(screen.queryByText("存在未保存的修改")).toBeNull());
      expect(findDomainItem("dom-eng").getAttribute("aria-current")).toBe("page");
      expect(screen.getByTestId("domain-description-input")).toBeTruthy();

      // 放弃并离开：切换到目标域，编辑态卸载；路由回写发生在提交之后，守卫不再二次确认
      await user.click(findDomainItem("dom-empty"));
      await user.click((await screen.findAllByRole("button", { name: "放弃修改并离开" })).at(-1)!);
      await waitFor(() =>
        expect(findDomainItem("dom-empty").getAttribute("aria-current")).toBe("page"),
      );
      await waitFor(() => expect(screen.queryByTestId("domain-description-input")).toBeNull());
      flushModalMotion();
      await waitFor(() => expect(screen.queryByText("存在未保存的修改")).toBeNull());
      const switches = onRouteSync.mock.calls.filter(
        ([payload]) => payload.scope.kind === "domain" && payload.scope.domainId === "dom-empty",
      );
      expect(switches).toHaveLength(1);
      expect(apiClient.updateDomain).not.toHaveBeenCalled();
    });
  });
});
