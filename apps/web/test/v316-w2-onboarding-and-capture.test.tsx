// @vitest-environment happy-dom
import { AppWorkspace } from "@/AppWorkspace";
import { ConceptEmptyState } from "@/features/glossary/ConceptEmptyState";
import { CreateConceptDialog } from "@/features/glossary/CreateConceptDialog";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { PendingGroupSection } from "@/features/glossary/PendingGroupSection";
import { GraphEmptyState } from "@/features/graph/GraphViewStates";
import { SearchHomeEmptyState } from "@/features/search/SearchHomeEmptyState";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { buildAppTheme } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { searchHomeApiClient } from "@/lib/api-client-search";
import { v38ApiClient } from "@/lib/api-client-v38";
import { AuthProvider } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { clearRecentDocs, rememberRecentDoc } from "@/lib/recent-docs";
import { ToastApiBinding } from "@/lib/toast";
import {
  type AuthStatusResponse,
  type ContextLayerSummary,
  DEFAULT_DOMAIN_ID,
  type PendingConceptDetailResponse,
  type SystemStatusResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocumentsTree,
  buildSettings,
  createInteractiveQueryClient,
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
      listGovernanceProposals: vi.fn(),
      getDocumentsTree: vi.fn(),
      getSettings: vi.fn(),
      listDomains: vi.fn(),
      listConceptTypes: vi.fn(),
      listConcepts: vi.fn(),
      getAiStatus: vi.fn(),
      createConcept: vi.fn(),
      getPendingConceptDetail: vi.fn(),
      fetchChangesSince: vi.fn(),
    },
  };
});

vi.mock("@/lib/api-client-search", () => ({
  searchHomeApiClient: {
    getSearchHomeHints: vi.fn(),
  },
}));

vi.mock("@/lib/api-client-v38", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client-v38")>();
  return {
    ...actual,
    v38ApiClient: {
      ...actual.v38ApiClient,
      generateDocumentSummaryAtLine: vi.fn(),
      getDocumentSummaryAtLine: vi.fn(),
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

function makeSummaryResponse(overrides: Partial<ContextLayerSummary> = {}): ContextLayerSummary {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    relative_path: "notes/gateway.md",
    start_line: 42,
    end_line: 45,
    content_hash: "sha256:1",
    passage_hash: "sha256:p1",
    status: "unauthorized",
    l0: null,
    l1_facts: [],
    citations: [],
    ...overrides,
  };
}

function buildAuthStatus(
  mode: "disabled_local_only" | "required",
  systemRole: "owner" | "contributor" = "owner",
): AuthStatusResponse {
  if (mode === "disabled_local_only") {
    return {
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: {
        account_id: "local-owner",
        username: "local-owner",
        system_role: "owner",
      },
      user: {
        user_id: "local-owner",
        name: "Local Owner",
        department_id: null,
        role_title: "Owner",
        email: "",
      },
      steward_domain_ids: [],
    };
  }
  return {
    auth_mode: "required",
    authenticated: true,
    needs_bootstrap: false,
    oidc_enabled: false,
    account: {
      account_id: systemRole === "owner" ? "acc-owner" : "acc-contrib",
      username: systemRole,
      system_role: systemRole,
    },
    user: {
      user_id: systemRole === "owner" ? "usr-owner" : "usr-contrib",
      name: systemRole === "owner" ? "Owner" : "Contributor",
      department_id: null,
      role_title: systemRole === "owner" ? "Owner" : "Contributor",
      email: `${systemRole}@example.com`,
    },
    steward_domain_ids: [],
  };
}

function buildSystemStatus(
  overrides: Partial<SystemStatusResponse["counts"]> = {},
): SystemStatusResponse {
  return {
    library_name: "demo-vault",
    ontology_version: 1,
    last_synced_at: null,
    watcher_enabled: true,
    git_available: false,
    counts: {
      docs: 5,
      drifted_docs: 0,
      concepts: 2,
      pending_concepts: 1,
      invalid_concepts: 0,
      relations: 1,
      ...overrides,
    },
    recent_sync_events: [],
    load_error: null,
  };
}

function renderWithShell(
  node: ReactNode,
  authMode: "disabled_local_only" | "required" = "disabled_local_only",
  systemRole: "owner" | "contributor" = "owner",
) {
  const qc = createInteractiveQueryClient();
  const authStatus = buildAuthStatus(authMode, systemRole);
  vi.mocked(apiClient.getAuthStatus).mockResolvedValue(authStatus);
  qc.setQueryData(queryKeys.authStatus, authStatus);
  return {
    qc,
    ...render(
      <ConfigProvider theme={buildAppTheme(false)}>
        <AntApp>
          <ToastApiBinding />
          <QueryClientProvider client={qc}>
            <AuthProvider>{node}</AuthProvider>
          </QueryClientProvider>
        </AntApp>
      </ConfigProvider>,
    ),
  };
}

const pendingDetailFixture: PendingConceptDetailResponse = {
  pending_key: "限流策略",
  name: "限流策略",
  certification: "pending",
  draft_summary: "保护下游服务的核心限流规则。",
  ready_to_confirm: true,
  evidence: [
    {
      document_id: "doc-1",
      relative_path: "notes/gateway.md",
      content_hash: "sha256:1",
      locator: "L10",
      excerpt: "网关采用 [[限流策略]] 防止雪崩。",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

describe("v3.16 W2 onboarding, empty states, and search-to-concept capture", () => {
  beforeEach(() => {
    setupDomShims();
    window.location.hash = "#/search";
    clearRecentDocs();
    vi.clearAllMocks();

    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(buildSystemStatus());
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(buildAuthStatus("disabled_local_only"));
    vi.mocked(apiClient.listLibraries).mockResolvedValue({
      active_library_id: "lib-1",
      libraries: [
        {
          id: "lib-1",
          display_name: "demo-vault",
          root_path: "/tmp/demo-vault",
          last_opened_at: null,
        },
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
          name: "未分类",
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
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      embedding_index_enabled: false,
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
    });
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(pendingDetailFixture);
    vi.mocked(apiClient.fetchChangesSince).mockResolvedValue({
      changes: [],
      cursor: 0,
      latest_cursor: 0,
    });
    vi.mocked(searchHomeApiClient.getSearchHomeHints).mockResolvedValue({
      sample_terms: [
        { query: "限流策略", dir_label: "notes" },
        { query: "死信队列", dir_label: "kafka" },
      ],
    });
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "unauthorized", l0: null }),
    );
    vi.mocked(v38ApiClient.getDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "unauthorized", l0: null }),
    );
  });

  afterEach(() => {
    cleanup();
    clearRecentDocs();
  });

  it("S1: hides governance badge, org settings, and team visibility notices in disabled_local_only mode", async () => {
    const onPanelChange = vi.fn();
    renderWithShell(
      <AppWorkspace themeMode="light" resolvedDark={false} onToggleTheme={vi.fn()} />,
      "disabled_local_only",
    );

    expect(await screen.findByTestId("search-home-empty-state")).toBeTruthy();
    expect(screen.queryByTestId("top-governance-badge")).toBeNull();
    expect(apiClient.listGovernanceProposals).not.toHaveBeenCalled();

    cleanup();
    renderWithShell(
      <SettingsLayout panel="org" onPanelChange={onPanelChange} />,
      "disabled_local_only",
    );
    await waitFor(() => expect(onPanelChange).toHaveBeenCalledWith("models"));
    const menuItems = Array.from(document.querySelectorAll('[data-testid^="settings-menu-"]'));
    expect(menuItems.map((el) => el.textContent)).toEqual([
      "模型与索引",
      "隐私保护",
      "AI 助手（MCP）",
      "备份与恢复",
      "运行日志",
    ]);
    expect(screen.queryByTestId("settings-menu-org")).toBeNull();
    expect(screen.queryByTestId("org-directory-panel")).toBeNull();

    cleanup();
    const { qc } = renderWithShell(
      <PendingConceptDetail
        pendingKey={pendingDetailFixture.pending_key}
        onConfirmed={vi.fn()}
        onRejected={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
      "disabled_local_only",
    );
    qc.setQueryData(
      queryKeys.pendingConceptDetail(pendingDetailFixture.pending_key),
      pendingDetailFixture,
    );
    expect(await screen.findByTestId("btn-confirm-concept")).toBeTruthy();
    expect(screen.getByTestId("btn-confirm-concept").textContent).toContain("确认保存");
    expect(screen.queryByTestId("confirm-excerpt-visibility-notice")).toBeNull();

    cleanup();
    const user = userEvent.setup();
    renderWithShell(
      <PendingGroupSection
        group={{
          key: "notes",
          label: "notes",
          count: 1,
          items: [
            {
              id: "pending:限流策略",
              pending_key: "限流策略",
              name: "限流策略",
              summary: "限流策略简介",
              key_points_preview: [],
              certification: "pending",
              format_status: "valid",
              note_path: "",
              properties_count: 0,
              relations_count: 0,
              domain_ids: [DEFAULT_DOMAIN_ID],
              tags: [],
              aliases: [],
              ready_to_confirm: true,
              evidence_count: 1,
            },
          ],
        }}
        onOpenCard={vi.fn()}
      />,
      "disabled_local_only",
    );
    await user.click(screen.getByTestId("pending-group-select-all"));
    expect(await screen.findByTestId("pending-group-actions")).toBeTruthy();
    expect(screen.queryByTestId("batch-confirm-excerpt-notice")).toBeNull();
  });

  it("S1: preserves governance badge, org settings, and team visibility notices in required mode", async () => {
    renderWithShell(
      <AppWorkspace themeMode="light" resolvedDark={false} onToggleTheme={vi.fn()} />,
      "required",
    );
    expect(await screen.findByTestId("top-governance-badge")).toBeTruthy();

    cleanup();
    renderWithShell(<SettingsLayout panel="models" onPanelChange={vi.fn()} />, "required");
    const menuItems = Array.from(document.querySelectorAll('[data-testid^="settings-menu-"]'));
    expect(menuItems.map((el) => el.textContent)).toEqual([
      "模型与索引",
      "隐私保护",
      "AI 助手（MCP）",
      "账号与组织",
      "备份与恢复",
      "运行日志",
    ]);
    expect(screen.getByTestId("settings-menu-org")).toBeTruthy();

    cleanup();
    const { qc } = renderWithShell(
      <PendingConceptDetail
        pendingKey={pendingDetailFixture.pending_key}
        onConfirmed={vi.fn()}
        onRejected={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
      "required",
    );
    qc.setQueryData(
      queryKeys.pendingConceptDetail(pendingDetailFixture.pending_key),
      pendingDetailFixture,
    );
    expect(await screen.findByTestId("confirm-excerpt-visibility-notice")).toBeTruthy();
    expect(screen.getByTestId("confirm-excerpt-visibility-notice").textContent).toContain(
      "出处摘录将对团队可见",
    );

    cleanup();
    const user = userEvent.setup();
    renderWithShell(
      <PendingGroupSection
        group={{
          key: "notes",
          label: "notes",
          count: 1,
          items: [
            {
              id: "pending:限流策略",
              pending_key: "限流策略",
              name: "限流策略",
              summary: "限流策略简介",
              key_points_preview: [],
              certification: "pending",
              format_status: "valid",
              note_path: "",
              properties_count: 0,
              relations_count: 0,
              domain_ids: [DEFAULT_DOMAIN_ID],
              tags: [],
              aliases: [],
              ready_to_confirm: true,
              evidence_count: 1,
            },
          ],
        }}
        onOpenCard={vi.fn()}
      />,
      "required",
    );
    await user.click(screen.getByTestId("pending-group-select-all"));
    expect(await screen.findByTestId("batch-confirm-excerpt-notice")).toBeTruthy();
  });

  it("S2: SearchHomeEmptyState renders status bar, sample terms, recent docs (max 3), and action cards", async () => {
    const user = userEvent.setup();
    rememberRecentDoc("doc-1");
    rememberRecentDoc("doc-2");
    rememberRecentDoc("doc-3");
    rememberRecentDoc("doc-4");

    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      total: 4,
      drifted_count: 0,
      items: [
        {
          id: "doc-1",
          title: "笔记 A",
          relative_path: "notes/a.md",
          status: "synced",
          content_hash: "h1",
          acknowledged_hash: "h1",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          concepts_count: 0,
          pending_count: 0,
          ingested_at: "2027-01-01T00:00:00Z",
          acknowledged_at: "2027-01-01T00:00:00Z",
        },
        {
          id: "doc-2",
          title: "笔记 B",
          relative_path: "notes/b.md",
          status: "synced",
          content_hash: "h2",
          acknowledged_hash: "h2",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          concepts_count: 0,
          pending_count: 0,
          ingested_at: "2027-01-01T00:00:00Z",
          acknowledged_at: "2027-01-01T00:00:00Z",
        },
        {
          id: "doc-3",
          title: "笔记 C",
          relative_path: "notes/c.md",
          status: "synced",
          content_hash: "h3",
          acknowledged_hash: "h3",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          concepts_count: 0,
          pending_count: 0,
          ingested_at: "2027-01-01T00:00:00Z",
          acknowledged_at: "2027-01-01T00:00:00Z",
        },
        {
          id: "doc-4",
          title: "笔记 D",
          relative_path: "notes/d.md",
          status: "synced",
          content_hash: "h4",
          acknowledged_hash: "h4",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          concepts_count: 0,
          pending_count: 0,
          ingested_at: "2027-01-01T00:00:00Z",
          acknowledged_at: "2027-01-01T00:00:00Z",
        },
      ],
      tree: [
        {
          kind: "dir",
          name: "notes",
          path: "notes",
          children: [
            { kind: "file", name: "a.md", path: "notes/a.md", document_id: "doc-1" },
            { kind: "file", name: "b.md", path: "notes/b.md", document_id: "doc-2" },
            { kind: "file", name: "c.md", path: "notes/c.md", document_id: "doc-3" },
            { kind: "file", name: "d.md", path: "notes/d.md", document_id: "doc-4" },
          ],
        },
      ],
    });

    const onRunQuery = vi.fn();
    const onOpenDocument = vi.fn();
    const onOpenMcpSetup = vi.fn();
    const onOpenModelsSetup = vi.fn();

    renderWithShell(
      <SearchHomeEmptyState
        systemStatus={buildSystemStatus({ docs: 5 })}
        onRunQuery={onRunQuery}
        onOpenDocument={onOpenDocument}
        onOpenMcpSetup={onOpenMcpSetup}
        onOpenModelsSetup={onOpenModelsSetup}
      />,
    );

    const statusBar = await screen.findByTestId("search-home-status-bar");
    expect(statusBar.textContent).toContain("已索引 5 篇笔记，文件变动自动更新");

    const sampleBtn = await screen.findByTestId("sample-term-限流策略");
    await user.click(sampleBtn);
    expect(onRunQuery).toHaveBeenCalledWith("限流策略");

    await user.click(screen.getByTestId("btn-hide-sample-terms"));
    expect(screen.queryByTestId("search-home-sample-terms")).toBeNull();

    const recentSection = await screen.findByTestId("search-home-recent-docs");
    const recentButtons = recentSection.querySelectorAll(
      '[data-testid^="search-home-recent-doc-"]',
    );
    expect(recentButtons).toHaveLength(3);

    expect(screen.getByTestId("search-home-mcp-card")).toBeTruthy();
    expect(screen.getByTestId("search-home-ai-guide-card")).toBeTruthy();
    await user.click(screen.getByTestId("btn-search-home-open-mcp"));
    expect(onOpenMcpSetup).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("btn-search-home-open-models"));
    expect(onOpenModelsSetup).toHaveBeenCalledTimes(1);

    cleanup();
    clearRecentDocs();
    renderWithShell(
      <SearchHomeEmptyState
        systemStatus={buildSystemStatus({ docs: 5 })}
        onRunQuery={onRunQuery}
        onOpenDocument={onOpenDocument}
        onOpenMcpSetup={onOpenMcpSetup}
        onOpenModelsSetup={onOpenModelsSetup}
      />,
    );
    expect(await screen.findByTestId("search-home-status-bar")).toBeTruthy();
    expect(screen.queryByTestId("search-home-recent-docs")).toBeNull();
  });

  it("S3 & S4: CreateConceptDialog prefills evidence summary, submits content_hash='', and preserves draft on error", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.createConcept).mockRejectedValueOnce(new Error("名称冲突"));

    const onCreated = vi.fn();
    renderWithShell(
      <CreateConceptDialog
        open
        onClose={vi.fn()}
        onCreated={onCreated}
        initialEvidence={{
          document_id: "doc-1",
          relative_path: "notes/gateway.md",
          locator: "L42",
          excerpt: "令牌桶用于平滑突发流量。第二句补充说明。",
          line_no: 42,
        }}
      />,
    );

    const preview = await screen.findByTestId("create-concept-evidence-preview");
    expect(preview.textContent).toContain("notes/gateway.md 第 42 行");
    const summaryInput = screen.getByTestId("create-concept-summary-input") as HTMLTextAreaElement;
    expect(summaryInput.value).toBe("令牌桶用于平滑突发流量。");
    expect(screen.getByText("更多选项（选填）")).toBeTruthy();
    expect(screen.queryByTestId("create-concept-alias-input")).toBeNull();

    const submitBtn = screen.getByTestId("btn-submit-create-concept");
    expect(submitBtn.textContent).toContain("确认保存");

    const nameInput = screen.getByTestId("create-concept-name-input") as HTMLInputElement;
    await user.type(nameInput, "令牌桶");
    await user.click(submitBtn);

    expect(await screen.findByTestId("create-concept-error")).toBeTruthy();
    expect(nameInput.value).toBe("令牌桶");
    expect(summaryInput.value).toBe("令牌桶用于平滑突发流量。");
    expect(onCreated).not.toHaveBeenCalled();

    vi.mocked(apiClient.createConcept).mockResolvedValueOnce({
      concept: {
        id: "c-token-bucket",
        domain_ids: [DEFAULT_DOMAIN_ID],
        name: "令牌桶",
        aliases: [],
        summary: "令牌桶用于平滑突发流量。",
        key_points: [],
        properties: {},
        tags: [],
        evidence: [],
        lifecycle: "active",
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/c-token-bucket.md",
        ontology_version: 1,
      },
      file_sha256: "sha-new",
      ontology_version: 2,
    });

    await user.click(submitBtn);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("c-token-bucket"));
    expect(vi.mocked(apiClient.createConcept).mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        name: "令牌桶",
        summary: "令牌桶用于平滑突发流量。",
        evidence: [
          expect.objectContaining({
            document_id: "doc-1",
            relative_path: "notes/gateway.md",
            content_hash: "",
            locator: "L42",
          }),
        ],
      }),
    );
  });

  it("S5: ConceptEmptyState and GraphEmptyState show no-wikilink guidance and invoke search/demo callbacks", async () => {
    const user = userEvent.setup();
    const onGoSearch = vi.fn();
    const onTryDemo = vi.fn();

    renderWithShell(
      <ConceptEmptyState variant="vacant" onGoSearch={onGoSearch} onTryDemo={onTryDemo} />,
    );
    expect(screen.getByText("暂无概念卡片")).toBeTruthy();
    await user.click(screen.getByTestId("btn-empty-go-search"));
    await user.click(screen.getByTestId("btn-empty-try-demo"));
    expect(onGoSearch).toHaveBeenCalledTimes(1);
    expect(onTryDemo).toHaveBeenCalledTimes(1);

    cleanup();
    const onGraphSearch = vi.fn();
    const onGraphDemo = vi.fn();
    renderWithShell(<GraphEmptyState onGoSearch={onGraphSearch} onTryDemo={onGraphDemo} />);
    expect(screen.getByText("暂无概念关系图谱")).toBeTruthy();
    await user.click(screen.getByTestId("btn-graph-empty-go-search"));
    await user.click(screen.getByTestId("btn-graph-empty-try-demo"));
    expect(onGraphSearch).toHaveBeenCalledTimes(1);
    expect(onGraphDemo).toHaveBeenCalledTimes(1);
  });

  it("S7: AppWorkspace with 0 docs and 0 concepts on #/search renders EmptyLibraryState in plain Chinese", async () => {
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(
      buildSystemStatus({
        docs: 0,
        concepts: 0,
        pending_concepts: 0,
        relations: 0,
      }),
    );

    renderWithShell(
      <AppWorkspace themeMode="light" resolvedDark={false} onToggleTheme={vi.fn()} />,
      "disabled_local_only",
    );

    const emptyLibrary = await screen.findByTestId("empty-library-state");
    expect(emptyLibrary.textContent).toContain("目录中还没有 Markdown 笔记");
    expect(emptyLibrary.textContent).not.toContain("知识本体");
  });

  it("1.2a: CreateConceptDialog upgrades first-sentence fallback with L0 summary and shows regenerate when configured", async () => {
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "ready", l0: "AI 提炼的 L0 简介。" }),
    );

    renderWithShell(
      <CreateConceptDialog
        open
        onClose={vi.fn()}
        onCreated={vi.fn()}
        initialEvidence={{
          document_id: "doc-1",
          relative_path: "notes/gateway.md",
          locator: "L42",
          excerpt: "令牌桶用于平滑突发流量。第二句补充说明。",
          line_no: 42,
        }}
      />,
    );

    const summaryInput = (await screen.findByTestId(
      "create-concept-summary-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => expect(summaryInput.value).toBe("AI 提炼的 L0 简介。"));

    const regenerateBtn = await screen.findByTestId("create-concept-summary-regenerate");
    expect(regenerateBtn).toBeTruthy();

    await user.click(regenerateBtn);
    await waitFor(() =>
      expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenLastCalledWith(
        "doc-1",
        { line: 42, force: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );

    cleanup();
    vi.mocked(v38ApiClient.generateDocumentSummaryAtLine).mockResolvedValue(
      makeSummaryResponse({ status: "unauthorized", l0: null }),
    );

    renderWithShell(
      <CreateConceptDialog
        open
        onClose={vi.fn()}
        onCreated={vi.fn()}
        initialEvidence={{
          document_id: "doc-1",
          relative_path: "notes/gateway.md",
          locator: "L42",
          excerpt: "令牌桶用于平滑突发流量。第二句补充说明。",
          line_no: 42,
        }}
      />,
    );

    const fallbackInput = (await screen.findByTestId(
      "create-concept-summary-input",
    )) as HTMLTextAreaElement;
    expect(fallbackInput.value).toBe("令牌桶用于平滑突发流量。");
    await waitFor(() =>
      expect(v38ApiClient.generateDocumentSummaryAtLine).toHaveBeenCalledTimes(3),
    );
    expect(screen.queryByTestId("create-concept-summary-regenerate")).toBeNull();
  });

  it("1.2b: CreateConceptDialog truncates 280-char evidence excerpt without splitting UTF-16 surrogate pairs", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.createConcept).mockResolvedValueOnce({
      concept: {
        id: "c-emoji",
        domain_ids: [DEFAULT_DOMAIN_ID],
        name: "表情符号测试",
        aliases: [],
        summary: "测试摘要。",
        key_points: [],
        properties: {},
        tags: [],
        evidence: [],
        lifecycle: "active",
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/c-emoji.md",
        ontology_version: 1,
      },
      file_sha256: "sha-emoji",
      ontology_version: 2,
    });

    const longExcerpt = `${"a".repeat(279)}😀extra`;
    renderWithShell(
      <CreateConceptDialog
        open
        onClose={vi.fn()}
        onCreated={vi.fn()}
        initialEvidence={{
          document_id: "doc-1",
          relative_path: "notes/emoji.md",
          locator: "L10",
          excerpt: longExcerpt,
          line_no: 10,
        }}
      />,
    );

    const nameInput = await screen.findByTestId("create-concept-name-input");
    await user.type(nameInput, "表情符号测试");
    await user.click(screen.getByTestId("btn-submit-create-concept"));

    await waitFor(() => expect(apiClient.createConcept).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.createConcept).mock.lastCall?.[0];
    const submitted = payload?.evidence?.[0]?.excerpt ?? "";
    expect(Array.from(submitted).length).toBe(280);
    expect(/[\uD800-\uDFFF]/.test(submitted.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))).toBe(
      false,
    );
  });

  it("1.5: SearchHomeEmptyState hides Owner-only MCP/Models cards and skips getAiStatus for Contributor", async () => {
    renderWithShell(
      <SearchHomeEmptyState
        systemStatus={buildSystemStatus({ docs: 5 })}
        onRunQuery={vi.fn()}
        onOpenDocument={vi.fn()}
        onOpenMcpSetup={vi.fn()}
        onOpenModelsSetup={vi.fn()}
      />,
      "required",
      "contributor",
    );

    expect(await screen.findByTestId("search-home-status-bar")).toBeTruthy();
    expect(screen.queryByTestId("search-home-mcp-card")).toBeNull();
    expect(screen.queryByTestId("search-home-ai-guide-card")).toBeNull();
    expect(apiClient.getAiStatus).not.toHaveBeenCalled();
  });
});
