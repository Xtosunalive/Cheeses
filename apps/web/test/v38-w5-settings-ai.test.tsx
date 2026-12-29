// @vitest-environment happy-dom
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { apiClient } from "@/lib/api-client";
import { parseHashRoute } from "@/lib/router";
import { ToastApiBinding } from "@/lib/toast";
import type { AiStatusResponse } from "@cheeses/shared";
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
    getSystemStatus: vi.fn(),
    updateAiModels: vi.fn(),
    testAiModel: vi.fn(),
  },
}));

const AI_STATUS_FULL: AiStatusResponse = {
  models: [
    {
      task: "chat",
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
  chat_egress: "local_loopback",
  embedding_egress: "local_loopback",
  embedding_index_enabled: true,
  embedding_isolated_count: 0,
  embedding_last_error: null,
};

function mount(node: React.ReactNode, queryClient = createInteractiveQueryClient()) {
  const res = render(
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </AntApp>,
  );
  return { ...res, queryClient };
}

describe("v3.10 W2: ModelsPanel 2-slot + inline embedding index", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_FULL);
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue({
      library_name: "demo",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 35,
        drifted_docs: 0,
        concepts: 0,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: null,
    });
    vi.mocked(apiClient.updateAiModels).mockReset();
    vi.mocked(apiClient.testAiModel).mockReset();
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("falls back #/settings/ai-discovery cleanly to models panel", () => {
    expect(parseHashRoute("#/settings/ai-discovery")).toEqual({
      view: "settings",
      panel: "models",
    });
  });

  it("renders chat and embedding cards in order with pure-icon save buttons", async () => {
    mount(<ModelsPanel />);
    await screen.findByTestId("default-model-base-url");
    const panel = screen.getByTestId("settings-models-panel");
    expectSettingsPanelBlocks(panel, [
      ["ai-chat-model-card", "对话模型"],
      ["ai-embedding-model-card", "向量模型（Embedding）"],
    ]);
    expect(screen.getByTestId("btn-save-default-model").getAttribute("aria-label")).toBe(
      "保存配置",
    );
    expect(screen.getByTestId("btn-save-embedding-model").getAttribute("aria-label")).toBe(
      "保存配置",
    );
  });

  it("shows isolated count and last_error alert when present", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_isolated_count: 2,
      embedding_last_error: "向量维度不匹配",
    });

    mount(<ModelsPanel />);
    const alert = await screen.findByTestId("embedding-index-alert");
    expect(alert.textContent).toContain("向量维度不匹配");
    expect(alert.textContent).toContain("2");
  });

  it("renders unconfigured hint for embedding when slot is not configured", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      models: AI_STATUS_FULL.models.map((m) =>
        m.task === "embedding" ? { ...m, enabled: false, base_url: "", model: "" } : m,
      ),
      ai_models_config: {
        default_model: AI_STATUS_FULL.ai_models_config!.default_model,
        overrides: {},
      },
    });

    mount(<ModelsPanel />);
    const hint = await screen.findByTestId("embedding-unconfigured-hint");
    expect(hint.textContent).toContain("关键词索引独立维护");
    expect(hint.textContent).toContain("配置并保存上方模型后开启语义索引");
    expect(screen.getByTestId("keyword-index-status").textContent).toContain("关键词索引 35 篇");
    expect(screen.queryByTestId("btn-embedding-sync-now")).toBeNull();
  });

  it("renders error state with nearby retry button when fetching aiStatus fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockRejectedValueOnce(new Error("服务不可用"));
    mount(<ModelsPanel />);
    const errBox = await screen.findByTestId("settings-models-error");
    expect(errBox.textContent).toContain("服务不可用");

    vi.mocked(apiClient.getAiStatus).mockResolvedValueOnce(AI_STATUS_FULL);
    await user.click(screen.getByTestId("settings-models-error-retry"));
    expect(await screen.findByTestId("embedding-index-section")).not.toBeNull();
  });

  it("renders keyword status failure with nearby retry and recovers", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getSystemStatus)
      .mockRejectedValueOnce(new Error("系统状态服务不可用"))
      .mockResolvedValueOnce({
        library_name: "demo",
        ontology_version: 1,
        last_synced_at: null,
        watcher_enabled: true,
        git_available: false,
        counts: {
          docs: 35,
          drifted_docs: 0,
          concepts: 0,
          pending_concepts: 0,
          invalid_concepts: 0,
          relations: 0,
        },
        recent_sync_events: [],
        load_error: null,
      });

    mount(<ModelsPanel />);
    const alert = await screen.findByTestId("keyword-index-alert");
    expect(alert.textContent).toContain("系统状态服务不可用");
    expect(screen.getByTestId("keyword-index-status").textContent).toContain("状态异常");

    await user.click(screen.getByTestId("keyword-index-alert-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("keyword-index-status").textContent).toContain("关键词索引 35 篇");
      expect(screen.queryByTestId("keyword-index-alert")).toBeNull();
    });
  });

  it("treats a system status load error as a keyword index failure", async () => {
    vi.mocked(apiClient.getSystemStatus).mockResolvedValueOnce({
      library_name: "demo",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 35,
        drifted_docs: 0,
        concepts: 0,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: "索引重建失败",
    });

    mount(<ModelsPanel />);
    const alert = await screen.findByTestId("keyword-index-alert");
    expect(alert.textContent).toContain("索引重建失败");
    expect(screen.getByTestId("keyword-index-status").textContent).toContain("状态异常");
  });

  it("renders embedding_indexed_count and triggers sync_embedding_now on click", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_indexed_count: 12,
      embedding_syncing: false,
    });
    vi.mocked(apiClient.updateAiModels).mockResolvedValue({
      models: AI_STATUS_FULL.models,
      ai_models_config: AI_STATUS_FULL.ai_models_config!,
      embedding_index_enabled: true,
    });

    mount(<ModelsPanel />);
    const statusEl = await screen.findByTestId("embedding-index-status");
    expect(statusEl.textContent).toContain("语义索引 12 条");
    expect(screen.getByTestId("keyword-index-status").textContent).toContain("关键词索引 35 篇");
    expect(screen.getByTestId("summary-freshness-status").textContent).toContain("旧摘要均为最新");

    const syncBtn = screen.getByTestId("btn-embedding-sync-now");
    expect(within(syncBtn).queryByRole("img")).toBeNull();
    await user.click(syncBtn);

    await waitFor(() =>
      expect(apiClient.updateAiModels).toHaveBeenCalledWith({ sync_embedding_now: true }),
    );
    expect((await screen.findByTestId("app-toast")).textContent).toContain(
      "已触发向量索引增量更新",
    );
  });

  it("polls aiStatus every 1500ms while embedding_syncing and stops when settled", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(apiClient.getAiStatus)
        .mockResolvedValueOnce({
          ...AI_STATUS_FULL,
          embedding_indexed_count: 3,
          embedding_syncing: true,
          stale_summary_docs_count: 4,
        })
        .mockResolvedValue({
          ...AI_STATUS_FULL,
          embedding_indexed_count: 8,
          embedding_syncing: false,
          stale_summary_docs_count: 4,
        });

      mount(<ModelsPanel />);
      await vi.waitFor(() => {
        expect(screen.getByTestId("embedding-index-status").textContent).toContain("索引更新中…");
      });
      const syncBtn = screen.getByTestId("btn-embedding-sync-now");
      expect(syncBtn.className).toContain("ant-btn-loading");

      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => {
        expect(screen.getByTestId("embedding-index-status").textContent).toContain("语义索引 8 条");
      });
      expect(screen.getByTestId("summary-freshness-status").textContent).toContain(
        "旧摘要已失效 4 篇",
      );
      const callsAfterSettled = vi.mocked(apiClient.getAiStatus).mock.calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(vi.mocked(apiClient.getAiStatus).mock.calls.length).toBe(callsAfterSettled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves user draft on save error and shows Chinese toast", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.updateAiModels).mockRejectedValueOnce(new Error("AI_ENDPOINT_ERROR"));

    mount(<ModelsPanel />);
    const modelInput = await screen.findByTestId("default-model-name");
    await user.clear(modelInput);
    await user.type(modelInput, "custom-chat-draft");
    await user.click(screen.getByTestId("btn-save-default-model"));

    expect((await screen.findByTestId("app-toast")).textContent).toContain("保存失败");
    expect((screen.getByTestId("default-model-name") as HTMLInputElement).value).toBe(
      "custom-chat-draft",
    );
  });
});
