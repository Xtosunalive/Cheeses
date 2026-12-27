// @vitest-environment happy-dom
import { AppWorkspace } from "@/AppWorkspace";
import { buildAppTheme } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import { setDirtySession } from "@/lib/unsaved-guard";
import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocumentsTree,
  buildSettings,
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      getSystemStatus: vi.fn(),
      getAuthStatus: vi.fn(),
      listLibraries: vi.fn(),
      switchLibrary: vi.fn(),
      listGovernanceProposals: vi.fn(),
      getDocumentsTree: vi.fn(),
      getSettings: vi.fn(),
      listDomains: vi.fn(),
      listConceptTypes: vi.fn(),
      listConcepts: vi.fn(),
      search: vi.fn(),
      getGraph: vi.fn(),
      fetchChangesSince: vi.fn(),
    },
  };
});

vi.mock("@/lib/api-client-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client-core")>();
  return {
    ...actual,
    getExpectedLibraryId: () => "lib-1",
    getLibraryGeneration: () => 0,
    bumpLibraryGeneration: vi.fn(),
    setExpectedLibraryId: vi.fn(),
  };
});

function renderWorkspace(onToggleTheme = vi.fn()) {
  const qc = createInteractiveQueryClient();
  return {
    qc,
    onToggleTheme,
    ...render(
      <ConfigProvider theme={buildAppTheme(false)}>
        <AntApp>
          <ToastApiBinding />
          <QueryClientProvider client={qc}>
            <AppWorkspace themeMode="light" resolvedDark={false} onToggleTheme={onToggleTheme} />
          </QueryClientProvider>
        </AntApp>
      </ConfigProvider>,
    ),
  };
}

describe("v3.13 W2 (#251): AppWorkspace 拆分与合并侧栏外壳", () => {
  beforeEach(() => {
    setupDomShims();
    window.location.hash = "#/search";
    vi.clearAllMocks();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue({
      library_name: "demo-vault",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 2,
        drifted_docs: 0,
        concepts: 1,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: null,
    });
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue({
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: null,
      user: null,
      steward_domain_ids: [],
    });
    vi.mocked(apiClient.listLibraries).mockResolvedValue({
      active_library_id: "lib-1",
      libraries: [
        {
          id: "lib-1",
          display_name: "demo-vault",
          root_path: "/tmp/demo-vault",
          last_opened_at: null,
        },
        {
          id: "lib-2",
          display_name: "second-vault",
          root_path: "/tmp/second-vault",
          last_opened_at: null,
        },
      ],
    });
    vi.mocked(apiClient.switchLibrary).mockResolvedValue({
      active_library_id: "lib-2",
      library: {
        id: "lib-2",
        display_name: "second-vault",
        root_path: "/tmp/second-vault",
        last_opened_at: null,
      },
    });
    vi.mocked(apiClient.listGovernanceProposals).mockImplementation(async (q) => ({
      items:
        q?.scope === "mine"
          ? [
              {
                proposal_id: "prop-1",
                target_kind: "concept",
                target_id: "c-1",
                action_id: "concept.update",
                risk_tier: "L2",
                submitter_user_id: "u-1",
                submitter_name: "Alice",
                assignee_steward_ids: [],
                base_file_sha256: "sha",
                base_snapshot: {},
                patch_payload: {},
                conflict_fields: [],
                status: "pending",
                reviewer_user_id: null,
                review_comment: "",
                created_at: "2026-12-27T00:00:00Z",
                resolved_at: null,
              },
            ]
          : [],
      pending_mine_count: 1,
      pending_steward_count: 0,
    }));
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(
      buildDocumentsTree({
        tree: [{ name: "notes", path: "notes", kind: "dir", children: [] }],
      }),
    );
    vi.mocked(apiClient.getSettings).mockResolvedValue(buildSettings());
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [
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
      ontology_version: 1,
    });
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: [],
      ontology_version: 1,
    });
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    vi.mocked(apiClient.search).mockResolvedValue({ documents: [], concepts: [] });
    vi.mocked(apiClient.getGraph).mockResolvedValue({ center_id: "", nodes: [], edges: [] });
    vi.mocked(apiClient.fetchChangesSince).mockResolvedValue({
      cursor: 0,
      latest_cursor: 0,
      changes: [],
    });
  });

  afterEach(async () => {
    setDirtySession("test-dirty-edit", null);
    window.location.hash = "";
    await flushModalMotion();
    cleanup();
  });

  it("支持合并侧栏展开/收起切换、主导航选中态与待办计数胶囊（无重复锚点）", async () => {
    const user = userEvent.setup();
    renderWorkspace();

    const nav = await screen.findByTestId("nav-rail");
    expect(nav.getAttribute("data-collapsed")).toBe("false");
    expect(nav.className).toContain("w-[232px]");

    // 品牌入口与待办入口全页各自唯一（不与顶栏重复）
    expect(screen.getAllByTestId("brand-home")).toHaveLength(1);
    const govBtn = await screen.findByTestId("top-governance-badge");
    expect(screen.getAllByTestId("top-governance-badge")).toHaveLength(1);
    await waitFor(() => expect(govBtn.textContent).toContain("1"));

    // 选中态与高亮反差
    expect(screen.getByTestId("nav-search").getAttribute("aria-current")).toBe("page");
    await user.click(govBtn);
    await waitFor(() => {
      expect(screen.getByTestId("top-governance-badge").getAttribute("aria-current")).toBe("page");
      expect(window.location.hash).toBe("#/governance");
    });

    // 折叠与展开切换
    const toggleBtn = screen.getByTestId("btn-toggle-sidebar");
    await user.click(toggleBtn);
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    expect(nav.className).toContain("w-[60px]");
    expect(screen.getByTestId("merged-subnav-host").hidden).toBe(true);

    await user.click(toggleBtn);
    expect(nav.getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByTestId("merged-subnav-host").hidden).toBe(false);
  });

  it("将数据源目录树、概念库域树与设置菜单挂载进单一 merged-subnav-host，并在收起时隐藏且保持单实例挂载", async () => {
    const user = userEvent.setup();
    renderWorkspace();

    const host = await screen.findByTestId("merged-subnav-host");

    // 数据源：目录树挂载在 merged-subnav-host 内，且不渲染重复收起按钮
    await user.click(screen.getByTestId("nav-sources"));
    const docTree = await screen.findByTestId("cheeses-doc-tree");
    expect(host.contains(docTree)).toBe(true);
    expect(screen.queryByTestId("doc-tree-collapse-btn")).toBeNull();

    // 概念库：域树挂载在 merged-subnav-host 内，文档树卸载
    await user.click(screen.getByTestId("nav-glossary"));
    const domainSidebar = await screen.findByTestId("glossary-domain-sidebar");
    expect(host.contains(domainSidebar)).toBe(true);
    expect(screen.queryByTestId("cheeses-doc-tree")).toBeNull();

    // 设置：菜单挂载在 merged-subnav-host 内，且无独立 settings-sider
    await user.click(screen.getByTestId("nav-settings"));
    const settingsMenu = await screen.findByTestId("settings-menu");
    expect(host.contains(settingsMenu)).toBe(true);
    expect(screen.getByTestId("settings-menu-models")).not.toBeNull();
    expect(screen.queryByTestId("settings-sider")).toBeNull();

    // 收起侧栏时宿主具备 hidden 属性，二级导航仍保持单实例挂载且不重复渲染独立侧栏
    await user.click(screen.getByTestId("btn-toggle-sidebar"));
    expect(host.hidden).toBe(true);
    expect(host.contains(settingsMenu)).toBe(true);
    expect(screen.queryByTestId("settings-sider")).toBeNull();

    // 再次展开恢复可见，原 DOM 实例仍在位
    await user.click(screen.getByTestId("btn-toggle-sidebar"));
    expect(host.hidden).toBe(false);
    expect(screen.getByTestId("settings-menu")).toBe(settingsMenu);
    expect(host.contains(settingsMenu)).toBe(true);
  });

  it("保留主题切换、切库与未保存退出守卫", async () => {
    const user = userEvent.setup();
    const onToggleTheme = vi.fn();
    renderWorkspace(onToggleTheme);

    // 主题切换
    await user.click(await screen.findByTestId("action-toggle-theme"));
    expect(onToggleTheme).toHaveBeenCalledTimes(1);

    // 未保存守卫拦截导航：取消停留原路由，确认放行
    setDirtySession("test-dirty-edit", "概念草稿");
    try {
      await user.click(screen.getByTestId("nav-graph"));
      const cancelBtn = await screen.findByRole("button", { name: "留在本页继续编辑" });
      await user.click(cancelBtn);
      flushModalMotion();
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "留在本页继续编辑" })).toBeNull(),
      );
      expect(window.location.hash).toBe("#/search");

      await user.click(screen.getByTestId("nav-graph"));
      const leaveBtn = await screen.findByRole("button", { name: "放弃修改并离开" });
      await user.click(leaveBtn);
      flushModalMotion();
      await waitFor(() => expect(window.location.hash).toBe("#/graph"));
    } finally {
      setDirtySession("test-dirty-edit", null);
    }

    // 切库保持可用
    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("library-option-lib-2"));
    await waitFor(() => expect(apiClient.switchLibrary).toHaveBeenCalledWith("lib-2"));
  });

  it("挂载 AppWorkspace 时不产生 same key 的 console.error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderWorkspace();
      await screen.findByTestId("nav-rail");
      const sameKeyErrors = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => String(arg).includes("same key")),
      );
      expect(sameKeyErrors).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
