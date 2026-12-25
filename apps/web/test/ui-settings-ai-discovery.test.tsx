// @vitest-environment happy-dom
import { AiDiscoveryPanel } from "@/features/settings/AiDiscoveryPanel";
import { apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { ToastApiBinding } from "@/lib/toast";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import type {
  AiStatusResponse,
  DocumentsTreeResponse,
  GetAccessPolicyResponse,
  GetEvidenceOrganizeStatusResponse,
  ListLibrariesResponse,
  SummaryConsentView,
  SummaryQueueStatus,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  expectSettingsPanelBlocks,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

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
    getAiStatus: vi.fn(),
    runAiDiscovery: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
    getDocumentsTree: vi.fn(),
    listLibraries: vi.fn(),
    getEvidenceOrganizeStatus: vi.fn(),
    updateAiModels: vi.fn(),
  },
}));

vi.mock("@/lib/api-client-v38", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client-v38")>();
  return {
    ...actual,
    v38ApiClient: {
      getSummaryConsent: vi.fn(),
      enableSummaryConsent: vi.fn(),
      disableSummaryConsent: vi.fn(),
      getSummaryQueueStatus: vi.fn(),
      runSummaryQueue: vi.fn(),
      retrySummaryQueue: vi.fn(),
    },
  };
});

const AI_STATUS_READY: AiStatusResponse = {
  models: [
    {
      task: "discovery",
      base_url: "127.0.0.1:11434",
      model: "qwen2.5:14b",
      api_key_var: "CHEESES_AI_DISCOVERY_API_KEY_VAR",
      api_key_configured: true,
      enabled: true,
    },
    {
      task: "embedding",
      base_url: "http://127.0.0.1:11434/v1",
      model: "bge-m3",
      api_key_var: "",
      api_key_configured: false,
      enabled: true,
    },
    {
      task: "summary",
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_var: "",
      api_key_configured: false,
      enabled: true,
    },
  ],
  last_run: null,
  pending_delta_docs_count: 3,
  embedding_index_enabled: false,
  embedding_isolated_count: 0,
  embedding_last_error: null,
};

const AI_STATUS_SLOT_DISABLED: AiStatusResponse = {
  ...AI_STATUS_READY,
  models: AI_STATUS_READY.models.map((slot) => ({
    ...slot,
    enabled: false,
    api_key_configured: false,
  })),
};

const LIBRARIES_FIXTURE: ListLibrariesResponse = {
  active_library_id: "lib-1",
  libraries: [
    {
      id: "lib-1",
      display_name: "主知识库",
      root_path: "/tmp/lib-1",
      last_opened_at: "2026-12-20T00:00:00Z",
    },
  ],
};

const EVIDENCE_ORGANIZE_DEFAULT: GetEvidenceOrganizeStatusResponse = {
  status: {
    enabled: false,
    valid: false,
    status_reason: "",
    destination: null,
    endpoint: null,
    model_digest: null,
    generation: null,
    granted_at: null,
    epoch: 0,
    consent_epoch: 0,
    local_dir_prefixes: [],
    cloud_dir_prefixes: [],
    cloud_doc_ids_count: 0,
    granted_by: null,
  },
};

const SUMMARY_CONSENT_DEFAULT: SummaryConsentView = {
  enabled: false,
  destination: null,
  endpoint: null,
  model_digest: null,
  granted_at: null,
  local_dir_prefixes: [],
  cloud_dir_prefixes: [],
  cloud_doc_ids: [],
  model_configured: true,
  active_destination: "cloud_api",
  active_model: "qwen2.5:14b",
  invalidation_reason: null,
};

const SUMMARY_QUEUE_DEFAULT: SummaryQueueStatus = {
  enabled: false,
  state: "idle",
  active_job_id: null,
  total_count: 0,
  processed_count: 0,
  failed_count: 0,
  interrupted_count: 0,
  last_error: null,
  can_resume: false,
  can_retry: false,
  updated_at: null,
};

/** v1.3 生效态访问策略夹具（ADR-073；migrated_from_legacy 按用例覆盖）。 */
function accessPolicyResponse(
  overrides?: Partial<Pick<GetAccessPolicyResponse, "migrated_from_legacy">> & {
    allowedDirPrefixes?: string[];
    allowedDocIds?: string[];
    allowedDomainIds?: string[];
  },
): GetAccessPolicyResponse {
  return {
    access_policy: {
      ai_processing: {
        allowed_dir_prefixes: overrides?.allowedDirPrefixes ?? [],
        allowed_doc_ids: overrides?.allowedDocIds ?? [],
      },
      mcp_exposure: { allowed_domain_ids: overrides?.allowedDomainIds ?? [] },
    },
    migrated_from_legacy: overrides?.migrated_from_legacy ?? false,
    ontology_version: 2,
  };
}

const DOC_TREE: DocumentsTreeResponse = {
  tree: [
    {
      kind: "dir",
      name: "interviews",
      path: "interviews",
      children: [
        {
          kind: "file",
          name: "a.md",
          path: "interviews/a.md",
          document_id: "doc-1",
          status: "synced",
        },
      ],
    },
  ],
  items: [],
  total: 1,
  drifted_count: 0,
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

/** 统一挂载到带 QueryClient 与 Toast 的壳上，用例内只写被测面板。 */
function mount(node: React.ReactNode) {
  return render(<Harness>{node}</Harness>);
}

/** 触发一次受守卫的路由跳转：离开确认文案即逐项列出当前脏会话的提示语。 */
function LeaveProbe() {
  const { guardRoute } = useUnsavedExitGuard();
  return (
    <button type="button" onClick={() => guardRoute(() => undefined, null)}>
      probe-leave
    </button>
  );
}

describe("SPEC settings → 语义编译 panel (M9 / ADR-058 / ADR-064 / ADR-073 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_READY);
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(accessPolicyResponse());
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async () => ({
      access_policy: accessPolicyResponse().access_policy,
      ontology_version: 3,
    }));
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(DOC_TREE);
    vi.mocked(apiClient.listLibraries).mockReset();
    vi.mocked(apiClient.listLibraries).mockResolvedValue(LIBRARIES_FIXTURE);
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockReset();
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue(EVIDENCE_ORGANIZE_DEFAULT);
    vi.mocked(v38ApiClient.getSummaryConsent).mockReset();
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(SUMMARY_CONSENT_DEFAULT);
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockReset();
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(SUMMARY_QUEUE_DEFAULT);
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders the three pure-config cards in dependency order (allowlist → prefs → semantic-summary) with retired switches/prompts removed", async () => {
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByTestId("btn-save-ai-scope");
    await within(panel).findByTestId("semantic-summary-card");
    expectSettingsPanelBlocks(panel, [
      ["ai-scope-card", "允许范围"],
      ["ai-preferences-card", "策略开关"],
      ["semantic-summary-card", "语义索引与分层摘要"],
    ]);
    expect(within(panel).queryByTestId("ai-prompt-card-discovery")).toBeNull();
    expect(within(panel).queryByTestId("ai-prompt-card-wiki")).toBeNull();
    expect(within(panel).queryByTestId("pref-switch-synonym")).toBeNull();
    expect(within(panel).queryByTestId("pref-switch-relations")).toBeNull();
    expect(within(panel).queryByTestId("ai-status-card")).toBeNull();
    expect(within(panel).queryByTestId("btn-run-incremental-discovery")).toBeNull();
    expect(screen.queryByTestId("ai-discovery-slot-disabled-hint")).toBeNull();
    expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull();
    expect(screen.queryByTestId("ai-models-card")).toBeNull();
  });

  it("hides ai-scope-card structurally for local_loopback model leaving prefs and semantic-summary cards (ADR-083 / W1+W5)", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_READY,
      pending_delta_docs_count: 0,
      pii_skipped_docs_count: 2,
      discovery_egress: "local_loopback",
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue({
      ...SUMMARY_CONSENT_DEFAULT,
      active_destination: "local_loopback",
    });
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByText("策略开关");
    await within(panel).findByTestId("semantic-summary-card");
    expect(within(panel).queryByTestId("ai-scope-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-status-card")).toBeNull();
    expectSettingsPanelBlocks(panel, [
      ["ai-preferences-card", "策略开关"],
      ["semantic-summary-card", "语义索引与分层摘要"],
    ]);
  });

  it("renders ai-scope-card when discovery is local_loopback but summary is overridden to cloud_api", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_READY,
      discovery_egress: "local_loopback",
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue({
      ...SUMMARY_CONSENT_DEFAULT,
      active_destination: "cloud_api",
    });
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByTestId("ai-scope-card");
    await within(panel).findByTestId("semantic-summary-card");
    expectSettingsPanelBlocks(panel, [
      ["ai-scope-card", "允许范围"],
      ["ai-preferences-card", "策略开关"],
      ["semantic-summary-card", "语义索引与分层摘要"],
    ]);
  });

  it("hides all downstream cards and shows only the model-setup guidance when all semantic models are not configured (ADR-083)", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_SLOT_DISABLED);
    const onNavigatePanel = vi.fn();
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel onNavigatePanel={onNavigatePanel} />);

    const hint = await screen.findByTestId("ai-discovery-slot-disabled-hint");
    expect(hint.textContent).toContain("自动整理模型未配置");
    const panel = screen.getByTestId("settings-ai-discovery-panel");
    // 对齐 auto-ontology SemanticCompilationForm：上游未配模型时隐藏下游全部卡片
    expect(within(panel).queryByTestId("ai-scope-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-status-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-preferences-card")).toBeNull();
    expect(within(panel).queryByTestId("semantic-summary-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-prompt-card-discovery")).toBeNull();
    expect(within(panel).queryByTestId("ai-prompt-card-wiki")).toBeNull();

    await user.click(within(panel).getByTestId("link-goto-models"));
    expect(onNavigatePanel).toHaveBeenCalledWith("models");
  });

  it("renders semantic-summary-card while hiding ai-preferences-card when only embedding slot is configured", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_READY,
      models: AI_STATUS_READY.models.map((slot) =>
        slot.task === "embedding" ? slot : { ...slot, enabled: false },
      ),
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue({
      ...SUMMARY_CONSENT_DEFAULT,
      model_configured: false,
      active_destination: null,
      active_model: null,
    });
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByTestId("semantic-summary-card");
    expect(within(panel).queryByTestId("ai-preferences-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-discovery-slot-disabled-hint")).toBeNull();
    expectSettingsPanelBlocks(panel, [["semantic-summary-card", "语义索引与分层摘要"]]);
  });

  it("shows a closable migrated hint above the cards when GET access-policy reports migrated_from_legacy", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      accessPolicyResponse({ migrated_from_legacy: true }),
    );
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    // 旧库保守迁移提示条：页顶、可关闭、不占卡，引导核对「允许范围」并保存一次
    const hint = await screen.findByTestId("ai-scope-migrated-hint");
    expect(hint.textContent).toContain("保守迁移");
    expect(hint.textContent).toContain("允许范围");
    expect(within(hint).getByRole("button")).not.toBeNull();

    await user.click(within(hint).getByRole("button"));
    // happy-dom 不派发真实 CSS 过渡事件：每轮轮询补发 transitionend 让 rc-motion 完成
    // 离场（高负载下离场定时器可能被推迟，单次补发 + 默认 1s 会偶发超时，故放宽至 3s）
    flushModalMotion();
    await waitFor(
      () => {
        for (const node of document.querySelectorAll(".ant-alert, [data-show]")) {
          node.dispatchEvent(new Event("transitionend"));
        }
        expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull();
      },
      { timeout: 3000 },
    );
  });

  it("migrated hint disappears in place after saving the ai scope (cache flips migrated_from_legacy)", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      accessPolicyResponse({ migrated_from_legacy: true }),
    );
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("ai-scope-migrated-hint");
    // 勾选目录并保存：PATCH 成功即写盘固化，迁移标记随缓存就地收敛
    await user.click(screen.getByTestId("zone-dir-check-interviews"));
    await user.click(screen.getByTestId("btn-save-ai-scope"));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull());
  });

  it("btn-save-ai-scope stays clean-state disabled and PATCHes the whole ai_processing block with checked dirs", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const saveButton = await screen.findByTestId("btn-save-ai-scope");
    expect(saveButton.getAttribute("disabled")).not.toBeNull();

    // 允许范围卡复用 ZoneDocTreePicker：勾选目录 → 脏态启用保存 → 整块提交 ai_processing
    await user.click(screen.getByTestId("zone-dir-check-interviews"));
    expect(saveButton.getAttribute("disabled")).toBeNull();

    await user.click(saveButton);
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      ai_processing: { allowed_dir_prefixes: ["interviews"], allowed_doc_ids: [] },
    });
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 保存成功后基线更新：保存钮回到不可点
    await waitFor(() => expect(saveButton.getAttribute("disabled")).not.toBeNull());
    // 绝不夹带 mcp_exposure 子块
    const payload = vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty("mcp_exposure");
  });

  it("collecting a single file via the picker submits allowed_doc_ids and keeps dir prefixes empty", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("btn-save-ai-scope");
    await user.click(screen.getByTestId("zone-dir-toggle-interviews"));
    // 勾选已允许目录下的单文件：拆包展开后目录退场、仅保留单文档
    await user.click(screen.getByTestId("zone-file-check-interviews/a.md"));

    await user.click(screen.getByTestId("btn-save-ai-scope"));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: ["doc-1"] },
    });
  });

  it("prunes stale allowed_doc_ids absent from documents tree before submitting access policy", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: ["deleted-doc-999"] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 2,
    });
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("btn-save-ai-scope");
    await user.click(screen.getByTestId("zone-dir-toggle-interviews"));
    await user.click(screen.getByTestId("zone-file-check-interviews/a.md"));

    await user.click(screen.getByTestId("btn-save-ai-scope"));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: ["doc-1"] },
    });
  });
});
