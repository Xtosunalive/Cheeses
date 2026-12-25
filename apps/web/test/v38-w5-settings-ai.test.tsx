// @vitest-environment happy-dom
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { SemanticSummaryCard } from "@/features/settings/SemanticSummaryCard";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { AiStatusResponse } from "@cheeses/shared";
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
    testAiModel: vi.fn(),
  },
}));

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

  it("renders unconfigured guidance for embedding when model is disabled", async () => {
    const onNavigatePanel = vi.fn();
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      models: AI_STATUS_FULL.models.map((m) => ({ ...m, enabled: false })),
    });

    mount(<SemanticSummaryCard onNavigatePanel={onNavigatePanel} />);
    await screen.findByTestId("embedding-unconfigured-hint");
    expect(screen.getByTestId("embedding-index-switch").getAttribute("disabled")).not.toBeNull();

    await user.click(screen.getByTestId("embedding-goto-models"));
    expect(onNavigatePanel).toHaveBeenCalledWith("models");
  });

  it("renders error state with nearby retry button when fetching aiStatus fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAiStatus).mockRejectedValueOnce(new Error("服务不可用"));
    mount(<SemanticSummaryCard />);
    const errBox = await screen.findByTestId("semantic-summary-error");
    expect(errBox.textContent).toContain("服务不可用");

    vi.mocked(apiClient.getAiStatus).mockResolvedValueOnce(AI_STATUS_FULL);
    await user.click(screen.getByTestId("semantic-summary-error-retry"));
    expect(await screen.findByTestId("embedding-index-section")).not.toBeNull();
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

  it("uses distinct dot colors for syncing vs idle error states", async () => {
    // 1. syncing=true -> non-empty warning color
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 3,
      embedding_syncing: true,
    });

    mount(<SemanticSummaryCard />);
    const syncingDot = (await screen.findByTestId("embedding-index-status")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    expect(syncingDot.style.backgroundColor).toBeTruthy();
    cleanup();

    // 2. lastError && !syncing -> muted tertiary dot differs from error dot
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_FULL,
      embedding_index_enabled: true,
      embedding_indexed_count: 3,
      embedding_syncing: false,
      embedding_last_error: "端点不可达",
    });

    mount(<SemanticSummaryCard />);
    const mutedDot = (await screen.findByTestId("embedding-index-status")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    const errorDot = (await screen.findByTestId("embedding-last-error")).querySelector(
      'span[aria-hidden="true"]',
    ) as HTMLElement;
    expect(mutedDot.style.backgroundColor).toBeTruthy();
    expect(mutedDot.style.backgroundColor).not.toBe(errorDot.style.backgroundColor);
    expect(mutedDot.style.backgroundColor).not.toBe(syncingDot.style.backgroundColor);
  });
});
