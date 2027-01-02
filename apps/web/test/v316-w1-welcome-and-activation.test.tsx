// @vitest-environment happy-dom
import { AppWorkspace } from "@/AppWorkspace";
import { buildAppTheme } from "@/lib/antd-theme";
import { apiClient, getLibraryGeneration, setExpectedLibraryId } from "@/lib/api-client";
import { clearRecentDocs, getRecentDocIds, rememberRecentDoc } from "@/lib/recent-docs";
import { ToastApiBinding } from "@/lib/toast";
import { setDirtySession } from "@/lib/unsaved-guard";
import { DEFAULT_DOMAIN_ID, type SystemStatusResponse } from "@cheeses/shared";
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
      registerLibrary: vi.fn(),
      switchLibrary: vi.fn(),
      mountDemoLibrary: vi.fn(),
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

function buildStatus(overrides?: Partial<SystemStatusResponse>): SystemStatusResponse {
  return {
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
    ...overrides,
  };
}

function makeLib(id: string, display_name: string, root_path: string, is_demo?: boolean) {
  return { id, display_name, root_path, last_opened_at: null, ...(is_demo ? { is_demo } : {}) };
}

function setupWorkspaceMocks() {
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
      makeLib("lib-1", "demo-vault", "/tmp/demo-vault"),
      makeLib("lib-2", "second-vault", "/tmp/second-vault"),
    ],
  });
  vi.mocked(apiClient.listGovernanceProposals).mockResolvedValue({
    items: [],
    pending_mine_count: 0,
    pending_steward_count: 0,
  });
  vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(buildDocumentsTree());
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
  vi.mocked(apiClient.listConceptTypes).mockResolvedValue({ items: [], ontology_version: 1 });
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
}

function renderWorkspace() {
  const qc = createInteractiveQueryClient();
  return render(
    <ConfigProvider theme={buildAppTheme(false)}>
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={qc}>
          <AppWorkspace themeMode="light" resolvedDark={false} onToggleTheme={vi.fn()} />
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>,
  );
}

describe("v3.16 W1: WelcomePage 引导页、示例库横幅与切库落地", () => {
  beforeEach(() => {
    setupDomShims();
    window.location.hash = "#/search";
    setExpectedLibraryId(null);
    clearRecentDocs();
    vi.clearAllMocks();
    setupWorkspaceMocks();
  });

  afterEach(async () => {
    setDirtySession("test-dirty-edit", null);
    setExpectedLibraryId(null);
    clearRecentDocs();
    window.location.hash = "";
    await flushModalMotion();
    cleanup();
  });

  it("welcome_mode 时全屏渲染欢迎页、不加载侧栏/顶栏与待办/增量轮询，并支持切换交互预览标本", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildStatus({ library_name: "", welcome_mode: true }),
    );

    renderWorkspace();

    const welcomePage = await screen.findByTestId("welcome-page");
    expect(welcomePage).not.toBeNull();
    expect(screen.queryByTestId("nav-rail")).toBeNull();
    expect(screen.queryByTestId("app-top-bar")).toBeNull();
    expect(apiClient.listGovernanceProposals).not.toHaveBeenCalled();
    expect(apiClient.fetchChangesSince).not.toHaveBeenCalled();

    const specimen = screen.getByTestId("welcome-live-specimen");
    const mcpStrip = screen.getByTestId("welcome-specimen-mcp");
    expect(specimen.textContent).toContain("工程复盘/redis-cache-avalanche.md");
    expect(specimen.textContent).toContain("第 42–43 行命中");
    expect(mcpStrip.textContent).toContain("工程复盘/redis-cache-avalanche.md:42-43");

    await user.click(screen.getByText("发版回滚步骤"));
    expect(specimen.textContent).toContain("运维手册/release-rollback-checklist.md");
    expect(specimen.textContent).toContain("第 27–28 行命中");
    expect(mcpStrip.textContent).toContain("运维手册/release-rollback-checklist.md:27-28");

    await user.click(screen.getByText("P18 告警"));
    expect(specimen.textContent).toContain("工程复盘/p18-gateway-timeout.md");
    expect(specimen.textContent).toContain("第 19–20 行命中");
    expect(mcpStrip.textContent).toContain("工程复盘/p18-gateway-timeout.md:19-20");
  });

  it("WelcomePage 空路径或登记失败时内联报错、保留输入且不产生清理或代际副作用", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildStatus({ library_name: "", welcome_mode: true }),
    );
    vi.mocked(apiClient.registerLibrary).mockRejectedValue(new Error("目录不存在或无权访问"));

    rememberRecentDoc("doc-keep");
    const genBefore = getLibraryGeneration();

    renderWorkspace();
    await screen.findByTestId("welcome-page");

    // 空路径提交：内联报错，不请求接口
    await user.click(screen.getByTestId("btn-welcome-open-dir"));
    const emptyAlert = await screen.findByTestId("welcome-error-alert");
    expect(emptyAlert.textContent).toContain("请输入本地 Markdown 笔记目录路径");
    expect(apiClient.registerLibrary).not.toHaveBeenCalled();

    // 失败路径提交：内联报错、保留输入文本、不清空 recentDocs、不递增代际
    const input = screen.getByTestId("welcome-dir-input") as HTMLInputElement;
    await user.type(input, "/tmp/missing-vault");
    await user.click(screen.getByTestId("btn-welcome-open-dir"));

    const errorAlert = await screen.findByTestId("welcome-error-alert");
    expect(errorAlert.textContent).toContain("目录不存在或无权访问");
    expect(input.value).toBe("/tmp/missing-vault");
    expect(getRecentDocIds()).toEqual(["doc-keep"]);
    expect(getLibraryGeneration()).toBe(genBefore);
  });

  it("WelcomePage 打开目录成功时调用 registerLibrary(activate: true)、清空 recentDocs、递增代际并跳转 #/search", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary";
    rememberRecentDoc("doc-stale");
    const genBefore = getLibraryGeneration();

    vi.mocked(apiClient.getSystemStatus)
      .mockResolvedValueOnce(buildStatus({ library_name: "", welcome_mode: true }))
      .mockResolvedValue(buildStatus({ library_name: "my-notes", welcome_mode: false }));
    vi.mocked(apiClient.registerLibrary).mockResolvedValue({
      active_library_id: "lib-new",
      library: makeLib("lib-new", "my-notes", "/tmp/my-notes"),
    });

    renderWorkspace();
    await screen.findByTestId("welcome-page");

    await user.type(screen.getByTestId("welcome-dir-input"), "/tmp/my-notes");
    await user.click(screen.getByTestId("btn-welcome-open-dir"));

    await waitFor(() => {
      expect(apiClient.registerLibrary).toHaveBeenCalledWith({
        root_path: "/tmp/my-notes",
        activate: true,
      });
      expect(getRecentDocIds()).toEqual([]);
      expect(getLibraryGeneration()).toBe(genBefore + 1);
      expect(window.location.hash).toBe("#/search");
    });
    expect(await screen.findByTestId("nav-rail")).not.toBeNull();
  });

  it("WelcomePage 点击「先用示例笔记体验」调用 mountDemoLibrary、清空 recentDocs、递增代际并跳转 #/search", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary";
    rememberRecentDoc("doc-stale");
    const genBefore = getLibraryGeneration();

    vi.mocked(apiClient.getSystemStatus)
      .mockResolvedValueOnce(buildStatus({ library_name: "", welcome_mode: true }))
      .mockResolvedValue(
        buildStatus({ library_name: "示例笔记", welcome_mode: false, is_demo: true }),
      );
    vi.mocked(apiClient.mountDemoLibrary).mockResolvedValue({
      active_library_id: "lib-demo",
      library: makeLib("lib-demo", "示例笔记", "/tmp/demo-notes", true),
    });

    renderWorkspace();
    await screen.findByTestId("welcome-page");

    await user.click(screen.getByTestId("btn-welcome-try-demo"));

    await waitFor(() => {
      expect(apiClient.mountDemoLibrary).toHaveBeenCalledTimes(1);
      expect(getRecentDocIds()).toEqual([]);
      expect(getLibraryGeneration()).toBe(genBefore + 1);
      expect(window.location.hash).toBe("#/search");
    });
    expect(await screen.findByTestId("demo-library-banner")).not.toBeNull();
  });

  it("DemoLibraryBanner 复用 ManageLibrariesModal 切换自有目录：失败保持示例态，成功后退出示例态", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary";
    rememberRecentDoc("demo-doc-1");
    const genBefore = getLibraryGeneration();

    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildStatus({ library_name: "示例笔记", welcome_mode: false, is_demo: true }),
    );
    vi.mocked(apiClient.registerLibrary).mockRejectedValueOnce(new Error("无效的笔记目录"));

    renderWorkspace();

    const banner = await screen.findByTestId("demo-library-banner");
    expect(banner.textContent).toContain("当前正在浏览示例笔记");
    const switchBtn = screen.getByTestId("btn-switch-from-demo");
    expect(switchBtn.textContent).toContain("切换为我的目录");

    await user.click(switchBtn);
    expect(await screen.findByTestId("manage-libraries-modal")).not.toBeNull();

    const pathInput = await screen.findByTestId("input-library-root-path");
    await user.type(pathInput, "/tmp/bad-vault");
    await user.click(screen.getByTestId("btn-register-and-switch-library"));

    expect(await screen.findByText("无效的笔记目录")).not.toBeNull();
    expect(screen.getByTestId("demo-library-banner")).not.toBeNull();
    expect(getRecentDocIds()).toEqual(["demo-doc-1"]);
    expect(getLibraryGeneration()).toBe(genBefore);
    expect(window.location.hash).toBe("#/glossary");

    // 修正路径后激活成功：退出示例横幅、清空 recentDocs、递增代际并落地 #/search
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildStatus({ library_name: "own-vault", welcome_mode: false, is_demo: false }),
    );
    vi.mocked(apiClient.registerLibrary).mockResolvedValueOnce({
      active_library_id: "lib-own",
      library: makeLib("lib-own", "own-vault", "/tmp/own-vault"),
    });

    await user.clear(pathInput);
    await user.type(pathInput, "/tmp/own-vault");
    await user.click(screen.getByTestId("btn-register-and-switch-library"));

    await waitFor(() => {
      expect(apiClient.registerLibrary).toHaveBeenLastCalledWith({
        root_path: "/tmp/own-vault",
        activate: true,
      });
      expect(getRecentDocIds()).toEqual([]);
      expect(getLibraryGeneration()).toBe(genBefore + 1);
      expect(window.location.hash).toBe("#/search");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("demo-library-banner")).toBeNull();
    });
  });

  it("在 #/glossary 页点击品牌 Logo 与通过 LibrarySwitcher 切库均会落地 #/search 并清空 recentDocs", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary";

    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildStatus({ library_name: "demo-vault", welcome_mode: false }),
    );
    vi.mocked(apiClient.switchLibrary).mockResolvedValue({
      active_library_id: "lib-2",
      library: makeLib("lib-2", "second-vault", "/tmp/second-vault"),
    });

    renderWorkspace();

    const brandBtn = await screen.findByTestId("brand-home");
    await user.click(brandBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/search"));

    // 切回 #/glossary，通过 LibrarySwitcher 切库
    await user.click(screen.getByTestId("nav-glossary"));
    await waitFor(() => expect(window.location.hash).toBe("#/glossary"));

    rememberRecentDoc("doc-glossary-1");
    await user.click(screen.getByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("library-option-lib-2"));

    await waitFor(() => {
      expect(apiClient.switchLibrary).toHaveBeenCalledWith("lib-2");
      expect(getRecentDocIds()).toEqual([]);
      expect(window.location.hash).toBe("#/search");
    });
  });
});
