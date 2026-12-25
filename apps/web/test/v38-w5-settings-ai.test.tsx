// @vitest-environment happy-dom
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { SemanticSummaryCard } from "@/features/settings/SemanticSummaryCard";
import { apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import { hasDirtySessions } from "@/lib/unsaved-guard";
import type {
  AiStatusResponse,
  DocumentsTreeResponse,
  GetAccessPolicyResponse,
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
    updateAiModels: vi.fn(),
    listLibraries: vi.fn(),
    getDocumentsTree: vi.fn(),
    getAccessPolicy: vi.fn(),
    testAiModel: vi.fn(),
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
      pauseSummaryQueue: vi.fn(),
    },
  };
});

const AI_STATUS_FULL: AiStatusResponse = {
  models: [
    {
      task: "discovery",
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_var: "",
      api_key_configured: false,
      enabled: true,
      source: "ui_default",
    },
    {
      task: "embedding",
      base_url: "http://127.0.0.1:11434/v1",
      model: "bge-m3",
      api_key_var: "",
      api_key_configured: false,
      enabled: true,
      source: "ui_override",
    },
    {
      task: "summary",
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_var: "",
      api_key_configured: false,
      enabled: true,
      source: "ui_default",
    },
  ],
  ai_models_config: {
    default_model: {
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_configured: false,
      api_key_masked: "",
    },
    overrides: {
      embedding: {
        base_url: "http://127.0.0.1:11434/v1",
        model: "bge-m3",
        api_key_configured: false,
        api_key_masked: "",
      },
    },
  },
  last_run: null,
  pending_delta_docs_count: 0,
  discovery_egress: "local_loopback",
  embedding_index_enabled: false,
  embedding_isolated_count: 0,
  embedding_last_error: null,
};

const LIBRARIES: ListLibrariesResponse = {
  active_library_id: "lib-main",
  libraries: [
    {
      id: "lib-main",
      display_name: "研究笔记库",
      root_path: "/tmp/research",
      last_opened_at: "2026-12-20T00:00:00Z",
    },
  ],
};

const DOC_TREE: DocumentsTreeResponse = {
  tree: [
    {
      kind: "dir",
      name: "notes",
      path: "notes",
      children: [
        {
          kind: "file",
          name: "k.md",
          path: "notes/k.md",
          document_id: "doc-k",
          status: "synced",
        },
      ],
    },
  ],
  items: [],
  total: 1,
  drifted_count: 0,
};

const POLICY_CLOUD: GetAccessPolicyResponse = {
  access_policy: {
    ai_processing: {
      allowed_dir_prefixes: ["notes"],
      allowed_doc_ids: ["doc-k"],
    },
    mcp_exposure: { allowed_domain_ids: [] },
  },
  migrated_from_legacy: false,
  ontology_version: 1,
};

function makeConsent(overrides?: Partial<SummaryConsentView>): SummaryConsentView {
  return {
    enabled: false,
    destination: null,
    endpoint: null,
    model_digest: null,
    granted_at: null,
    local_dir_prefixes: [],
    cloud_dir_prefixes: [],
    cloud_doc_ids: [],
    model_configured: true,
    active_destination: "local_loopback",
    active_model: "qwen2.5:14b",
    invalidation_reason: null,
    ...overrides,
  };
}

function makeQueue(overrides?: Partial<SummaryQueueStatus>): SummaryQueueStatus {
  return {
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
    ...overrides,
  };
}

function mount(node: React.ReactNode, queryClient = createInteractiveQueryClient()) {
  const res = render(
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </AntApp>,
  );
  return { ...res, queryClient };
}

describe("v3.8 W5 Stage 2A: ModelsPanel + SemanticSummaryCard", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_FULL);
    vi.mocked(apiClient.updateAiModels).mockReset();
    vi.mocked(apiClient.listLibraries).mockReset();
    vi.mocked(apiClient.listLibraries).mockResolvedValue(LIBRARIES);
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(DOC_TREE);
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(POLICY_CLOUD);

    vi.mocked(v38ApiClient.getSummaryConsent).mockReset();
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent());
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockReset();
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(makeQueue());
    vi.mocked(v38ApiClient.enableSummaryConsent).mockReset();
    vi.mocked(v38ApiClient.disableSummaryConsent).mockReset();
    vi.mocked(v38ApiClient.runSummaryQueue).mockReset();
    vi.mocked(v38ApiClient.retrySummaryQueue).mockReset();
    vi.mocked(v38ApiClient.pauseSummaryQueue).mockReset();
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("ModelsPanel renders discovery, embedding, and summary slots cleanly", async () => {
    mount(<ModelsPanel />);
    await screen.findByTestId("ai-model-row-discovery");
    expect(screen.getByTestId("ai-model-row-embedding").textContent).toContain("语义检索模型");
    expect(screen.getByTestId("ai-model-row-summary").textContent).toContain("L0/L1 分层摘要");
  });

  it("toggles embedding index switch, shows isolated count/last_error, and handles unconfigured/error states", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: false,
      embedding_isolated_count: 2,
      embedding_last_error: "向量维度不匹配",
    });
    vi.mocked(apiClient.updateAiModels).mockResolvedValue({
      models: AI_STATUS_FULL.models,
      ai_models_config: AI_STATUS_FULL.ai_models_config!,
      embedding_index_enabled: true,
    });

    mount(<SemanticSummaryCard />);
    expect((await screen.findByTestId("embedding-last-error")).textContent).toContain(
      "向量维度不匹配",
    );
    expect(screen.getByTestId("embedding-isolated-count").textContent).toContain("2");

    await user.click(screen.getByTestId("embedding-index-switch"));
    await waitFor(() =>
      expect(apiClient.updateAiModels).toHaveBeenCalledWith({ embedding_index_enabled: true }),
    );

    // Toggle failure displays inline error
    vi.mocked(apiClient.updateAiModels).mockRejectedValueOnce(new Error("写入权限不足"));
    await user.click(screen.getByTestId("embedding-index-switch"));
    expect((await screen.findByTestId("embedding-toggle-error")).textContent).toContain(
      "写入权限不足",
    );
  });

  it("renders unconfigured guidance for embedding and summary when models are disabled", async () => {
    const onNavigatePanel = vi.fn();
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      models: AI_STATUS_FULL.models.map((m) => ({ ...m, enabled: false })),
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({ model_configured: false, active_destination: null, active_model: null }),
    );

    mount(<SemanticSummaryCard onNavigatePanel={onNavigatePanel} />);
    await screen.findByTestId("embedding-unconfigured-hint");
    expect(screen.getByTestId("summary-unconfigured-hint").textContent).toContain("未配置摘要模型");
    expect(screen.getByTestId("embedding-index-switch").getAttribute("disabled")).not.toBeNull();
    expect(screen.getByTestId("summary-consent-switch").getAttribute("disabled")).not.toBeNull();

    await user.click(screen.getByTestId("embedding-goto-models"));
    expect(onNavigatePanel).toHaveBeenCalledWith("models");
  });

  it("displays library name, destination, cloud scope, invalidation_reason, and clears v38 caches when disabled", async () => {
    const user = userEvent.setup();
    const qc = createInteractiveQueryClient();
    qc.setQueryData(queryKeys.passageSummary("p-1", "l1"), { passage_id: "p-1" });

    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({
        enabled: false,
        active_destination: "cloud_api",
        active_model: "gpt-4o-mini",
        invalidation_reason: "云端允许范围已变更，原增量摘要许可已失效，须重新确认。",
      }),
    );
    vi.mocked(v38ApiClient.enableSummaryConsent).mockResolvedValue(
      makeConsent({
        enabled: true,
        destination: "cloud_api",
        cloud_dir_prefixes: ["notes"],
        cloud_doc_ids: ["doc-k"],
        active_destination: "cloud_api",
        active_model: "gpt-4o-mini",
      }),
    );
    vi.mocked(v38ApiClient.disableSummaryConsent).mockResolvedValue(
      makeConsent({
        enabled: false,
        active_destination: "cloud_api",
        active_model: "gpt-4o-mini",
      }),
    );

    mount(<SemanticSummaryCard />, qc);
    await screen.findByTestId("summary-consent-section");
    const card = screen.getByTestId("semantic-summary-card");
    await waitFor(() => expect(card.textContent).toContain("研究笔记库"));
    expect(screen.getByTestId("summary-destination").textContent).toContain(
      "云端服务（gpt-4o-mini）",
    );
    await waitFor(() =>
      expect(screen.getByTestId("summary-scope-text").textContent).toContain("notes"),
    );
    expect(screen.getByTestId("summary-invalidation-alert").textContent).toContain(
      "云端允许范围已变更",
    );

    // Enable consent -> refetch returns enabled: true
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({
        enabled: true,
        destination: "cloud_api",
        cloud_dir_prefixes: ["notes"],
        cloud_doc_ids: ["doc-k"],
        active_destination: "cloud_api",
        active_model: "gpt-4o-mini",
      }),
    );
    await user.click(screen.getByTestId("summary-consent-switch"));
    await waitFor(() => expect(v38ApiClient.enableSummaryConsent).toHaveBeenCalledWith({}));
    await waitFor(() =>
      expect(screen.getByTestId("summary-consent-switch").getAttribute("aria-checked")).toBe(
        "true",
      ),
    );

    // Disable consent -> calls disableSummaryConsent and immediately removes passageSummary cache
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({ enabled: false, active_destination: "cloud_api", active_model: "gpt-4o-mini" }),
    );
    await user.click(screen.getByTestId("summary-consent-switch"));
    await waitFor(() => expect(v38ApiClient.disableSummaryConsent).toHaveBeenCalledTimes(1));
    expect(qc.getQueryData(queryKeys.passageSummary("p-1", "l1"))).toBeUndefined();
  });

  it("supports local directory selection and saving for local_loopback summary consent", async () => {
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.enableSummaryConsent).mockResolvedValue(
      makeConsent({ enabled: true, local_dir_prefixes: ["notes"] }),
    );

    mount(<SemanticSummaryCard />);
    await screen.findByTestId("zone-dir-check-notes");
    await user.click(screen.getByTestId("zone-dir-check-notes"));
    await user.click(screen.getByTestId("summary-save-local-scope"));
    await waitFor(() =>
      expect(v38ApiClient.enableSummaryConsent).toHaveBeenCalledWith({
        local_dir_prefixes: ["notes"],
      }),
    );
  });

  it("honestly distinguishes summary queue states: disabled, idle, running, interrupted(resume), failed(retry)", async () => {
    const user = userEvent.setup();

    // 1. disabled
    mount(<SemanticSummaryCard />);
    expect((await screen.findByTestId("summary-queue-disabled")).textContent).toContain(
      "当前已关闭",
    );
    cleanup();

    // 2. running
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent({ enabled: true }));
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "running", processed_count: 4, total_count: 10 }),
    );
    mount(<SemanticSummaryCard />);
    expect((await screen.findByTestId("summary-queue-running")).textContent).toContain("4 / 10");
    cleanup();

    // 3. interrupted -> resume button calls runSummaryQueue
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({
        enabled: true,
        state: "interrupted",
        interrupted_count: 1,
        last_error: "runtime_disposed",
      }),
    );
    vi.mocked(v38ApiClient.runSummaryQueue).mockResolvedValue({
      accepted: true,
      job_id: "job-2",
      state: "running",
      reason: null,
    });
    mount(<SemanticSummaryCard />);
    const interrupted = await screen.findByTestId("summary-queue-interrupted");
    expect(interrupted.textContent).toContain("上次重启时有未完成的更新任务，已暂停等待手动继续");
    await user.click(screen.getByTestId("btn-resume-summary-queue"));
    await waitFor(() => expect(v38ApiClient.runSummaryQueue).toHaveBeenCalledTimes(1));
    cleanup();

    // 4. failed -> retry button calls retrySummaryQueue({ force_retry_failed: true })
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "failed", failed_count: 3, last_error: "模型限流" }),
    );
    vi.mocked(v38ApiClient.retrySummaryQueue).mockResolvedValue({
      accepted: true,
      job_id: "job-3",
      state: "running",
      reason: null,
    });
    mount(<SemanticSummaryCard />);
    const failed = await screen.findByTestId("summary-queue-failed");
    expect(failed.textContent).toContain("模型限流");
    expect(failed.textContent).toContain("3");
    await user.click(screen.getByTestId("btn-retry-summary-queue"));
    await waitFor(() =>
      expect(v38ApiClient.retrySummaryQueue).toHaveBeenCalledWith({ force_retry_failed: true }),
    );
    cleanup();

    // 5. idle -> 立即更新 calls runSummaryQueue
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "idle" }),
    );
    mount(<SemanticSummaryCard />);
    const idleBtn = await screen.findByTestId("btn-run-summary-queue");
    expect(within(idleBtn).queryByRole("img")).toBeNull();
    await user.click(idleBtn);
    await waitFor(() => expect(v38ApiClient.runSummaryQueue).toHaveBeenCalledTimes(2));
  });

  it("renders error state with nearby retry button when fetching summary status fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockRejectedValueOnce(new Error("服务不可用"));
    mount(<SemanticSummaryCard />);
    const errBox = await screen.findByTestId("semantic-summary-error");
    expect(errBox.textContent).toContain("服务不可用");

    vi.mocked(apiClient.getAiStatus).mockResolvedValueOnce(AI_STATUS_FULL);
    await user.click(screen.getByTestId("semantic-summary-error-retry"));
    expect(await screen.findByTestId("embedding-index-section")).not.toBeNull();
  });

  it("tracks dirty state for local scope edits and clears passageSummary cache when narrowed scope is saved", async () => {
    const user = userEvent.setup();
    const qc = createInteractiveQueryClient();
    qc.setQueryData(queryKeys.passageSummary("p-narrow", "l1"), { passage_id: "p-narrow" });

    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({ enabled: true, local_dir_prefixes: [] }),
    );
    vi.mocked(v38ApiClient.enableSummaryConsent).mockResolvedValue(
      makeConsent({ enabled: true, local_dir_prefixes: ["notes"] }),
    );

    mount(<SemanticSummaryCard />, qc);
    await screen.findByTestId("zone-dir-check-notes");
    expect(hasDirtySessions()).toBe(false);

    await user.click(screen.getByTestId("zone-dir-check-notes"));
    expect(hasDirtySessions()).toBe(true);

    await user.click(screen.getByTestId("summary-save-local-scope"));
    await waitFor(() =>
      expect(v38ApiClient.enableSummaryConsent).toHaveBeenCalledWith({
        local_dir_prefixes: ["notes"],
      }),
    );
    await waitFor(() => expect(hasDirtySessions()).toBe(false));
    expect(qc.getQueryData(queryKeys.passageSummary("p-narrow", "l1"))).toBeUndefined();
  });

  it("shows plain Chinese toast without raw snake_case codes when summary queue run or retry is rejected", async () => {
    const user = userEvent.setup();

    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent({ enabled: true }));
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "idle" }),
    );
    vi.mocked(v38ApiClient.runSummaryQueue).mockResolvedValueOnce({
      accepted: false,
      job_id: null,
      state: "idle",
      reason: "no_candidates",
    });

    mount(<SemanticSummaryCard />);
    await user.click(await screen.findByTestId("btn-run-summary-queue"));
    const idleToast = await screen.findByTestId("app-toast");
    expect(idleToast.textContent).toContain("当前没有需要更新或重试的摘要");
    expect(idleToast.textContent).not.toContain("no_candidates");
    expect(idleToast.textContent).not.toContain("already_running");
    cleanup();
    flushModalMotion();

    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "failed", failed_count: 1, last_error: "上次失败" }),
    );
    vi.mocked(v38ApiClient.retrySummaryQueue).mockResolvedValueOnce({
      accepted: false,
      job_id: null,
      state: "running",
      reason: "already_running",
    });

    mount(<SemanticSummaryCard />);
    await user.click(await screen.findByTestId("btn-retry-summary-queue"));
    const retryToast = await screen.findByTestId("app-toast");
    expect(retryToast.textContent).toContain("已有摘要更新任务正在运行");
    expect(retryToast.textContent).not.toContain("already_running");
    expect(retryToast.textContent).not.toContain("no_candidates");
  });

  it("preserves local directory draft and dirty state when saving local summary scope fails", async () => {
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(
      makeConsent({ enabled: true, local_dir_prefixes: [] }),
    );
    vi.mocked(v38ApiClient.enableSummaryConsent).mockRejectedValueOnce(new Error("保存失败"));

    mount(<SemanticSummaryCard />);
    await user.click(await screen.findByTestId("zone-dir-check-notes"));
    expect(hasDirtySessions()).toBe(true);
    expect(screen.getByTestId("summary-scope-text").textContent).toContain("notes");

    const saveBtn = screen.getByTestId("summary-save-local-scope");
    expect(saveBtn.getAttribute("disabled")).toBeNull();
    await user.click(saveBtn);

    await waitFor(() => expect(v38ApiClient.enableSummaryConsent).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId("app-toast")).textContent).toContain("开启分层摘要失败");
    expect(hasDirtySessions()).toBe(true);
    expect(screen.getByTestId("summary-scope-text").textContent).toContain("notes");
    expect(screen.getByTestId("summary-save-local-scope").getAttribute("disabled")).toBeNull();
  });

  it("renders embedding_indexed_count and triggers incremental sync on btn-embedding-sync-now click", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 12,
      embedding_syncing: false,
    });
    vi.mocked(apiClient.updateAiModels).mockResolvedValue({
      models: AI_STATUS_FULL.models,
      ai_models_config: AI_STATUS_FULL.ai_models_config!,
      embedding_index_enabled: true,
    });

    mount(<SemanticSummaryCard />);
    const statusEl = await screen.findByTestId("embedding-index-status");
    expect(statusEl.textContent).toContain("已建向量 12");

    const syncBtn = screen.getByTestId("btn-embedding-sync-now");
    expect(within(syncBtn).queryByRole("img")).toBeNull();
    await user.click(syncBtn);

    await waitFor(() =>
      expect(apiClient.updateAiModels).toHaveBeenCalledWith({ embedding_index_enabled: true }),
    );
    expect((await screen.findByTestId("app-toast")).textContent).toContain(
      "已触发语义索引增量更新",
    );
  });

  it("renders syncing status, disables sync button via loading, and stops polling when embedding_syncing turns false", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(apiClient.getAiStatus)
        .mockResolvedValueOnce({
          ...AI_STATUS_FULL,
          embedding_index_enabled: true,
          embedding_indexed_count: 3,
          embedding_syncing: true,
        })
        .mockResolvedValue({
          ...AI_STATUS_FULL,
          embedding_index_enabled: true,
          embedding_indexed_count: 8,
          embedding_syncing: false,
        });

      mount(<SemanticSummaryCard />);
      await vi.waitFor(() => {
        expect(screen.getByTestId("embedding-index-status").textContent).toContain(
          "正在更新语义索引",
        );
      });
      const syncBtn = screen.getByTestId("btn-embedding-sync-now");
      expect(syncBtn.className).toContain("ant-btn-loading");

      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => {
        expect(screen.getByTestId("embedding-index-status").textContent).toContain("已建向量 8");
      });
      const callsAfterSettled = vi.mocked(apiClient.getAiStatus).mock.calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(vi.mocked(apiClient.getAiStatus).mock.calls.length).toBe(callsAfterSettled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Chinese error toast when btn-embedding-sync-now fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 4,
      embedding_syncing: false,
    });
    vi.mocked(apiClient.updateAiModels).mockRejectedValueOnce(new Error("向量模型端点不可达"));

    mount(<SemanticSummaryCard />);
    await user.click(await screen.findByTestId("btn-embedding-sync-now"));
    expect((await screen.findByTestId("app-toast")).textContent).toContain("向量模型端点不可达");
  });

  it("uses warning dot while syncing and muted tertiary dot when lastError coexists with idle indexed count", async () => {
    // 1. syncing=true -> matches summary-queue-running (token.colorWarning)
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 3,
      embedding_syncing: true,
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent({ enabled: true }));
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({ enabled: true, state: "running", processed_count: 1, total_count: 2 }),
    );

    mount(<SemanticSummaryCard />);
    const syncingDot = (await screen.findByTestId("embedding-index-status")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    const summaryRunningDot = (await screen.findByTestId("summary-queue-running")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    expect(syncingDot.style.backgroundColor).toBeTruthy();
    expect(syncingDot.style.backgroundColor).toBe(summaryRunningDot.style.backgroundColor);
    cleanup();

    // 2. lastError && !syncing -> matches summary-queue-disabled (token.colorTextTertiary), not colorSuccess
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 3,
      embedding_syncing: false,
      embedding_last_error: "端点不可达",
    });
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent({ enabled: false }));
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(makeQueue({ enabled: false }));

    mount(<SemanticSummaryCard />);
    const mutedDot = (await screen.findByTestId("embedding-index-status")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    const disabledDot = (await screen.findByTestId("summary-queue-disabled")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    const errorDot = (await screen.findByTestId("embedding-last-error")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    expect(mutedDot.style.backgroundColor).toBeTruthy();
    expect(mutedDot.style.backgroundColor).toBe(disabledDot.style.backgroundColor);
    expect(mutedDot.style.backgroundColor).not.toBe(errorDot.style.backgroundColor);
  });

  it("shows current document path and pause button while summary queue is running, and localizes user_paused and AI_ENDPOINT_ERROR", async () => {
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.getSummaryConsent).mockResolvedValue(makeConsent({ enabled: true }));
    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({
        enabled: true,
        state: "running",
        processed_count: 12,
        total_count: 100,
        current_relative_path: "notes/guide.md",
      }),
    );
    vi.mocked(v38ApiClient.pauseSummaryQueue).mockResolvedValueOnce({
      accepted: true,
      job_id: "job-1",
      state: "interrupted",
      reason: null,
    });

    mount(<SemanticSummaryCard />);
    const runningNode = await screen.findByTestId("summary-queue-running");
    expect(runningNode.textContent).toContain("notes/guide.md");
    await user.click(screen.getByTestId("btn-pause-summary-queue"));
    expect(v38ApiClient.pauseSummaryQueue).toHaveBeenCalledTimes(1);
    cleanup();

    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({
        enabled: true,
        state: "interrupted",
        last_error: "user_paused",
        can_resume: true,
      }),
    );
    mount(<SemanticSummaryCard />);
    const pausedAlert = await screen.findByTestId("summary-queue-interrupted");
    expect(pausedAlert.textContent).toContain("已暂停，已生成的摘要已保留");
    expect(pausedAlert.textContent).not.toContain("user_paused");
    cleanup();

    vi.mocked(v38ApiClient.getSummaryQueueStatus).mockResolvedValue(
      makeQueue({
        enabled: true,
        state: "failed",
        failed_count: 2,
        last_error: "AI_ENDPOINT_ERROR (502)",
      }),
    );
    mount(<SemanticSummaryCard />);
    const failedAlert = await screen.findByTestId("summary-queue-failed");
    expect(failedAlert.textContent).toContain("摘要模型接口返回错误");
    expect(failedAlert.textContent).not.toContain("AI_ENDPOINT_ERROR");
  });
});
