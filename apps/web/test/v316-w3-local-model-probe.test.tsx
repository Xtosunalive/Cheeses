// @vitest-environment happy-dom
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { AiStatusResponse, LocalModelProbeResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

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
    probeLocalModels: vi.fn(),
  },
}));

const AI_STATUS_EMPTY: AiStatusResponse = {
  models: [
    {
      task: "chat",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
      source: "none",
    },
    {
      task: "embedding",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
      source: "none",
    },
  ],
  ai_models_config: {
    default_model: {
      base_url: "",
      model: "",
      api_key_configured: false,
      api_key_masked: "",
    },
    overrides: {},
  },
  last_run: null,
  pending_delta_docs_count: 0,
  embedding_index_enabled: false,
  embedding_isolated_count: 0,
  embedding_last_error: null,
  embedding_syncing: false,
};

const PROBE_BOTH: LocalModelProbeResponse = {
  probed_at: "2027-01-02T12:00:00Z",
  providers: [
    { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", reachable: true },
    { provider: "lmstudio", base_url: "http://127.0.0.1:1234/v1", reachable: true },
  ],
  models: [
    {
      provider: "ollama",
      base_url: "http://127.0.0.1:11434/v1",
      model: "bge-m3",
      kind: "embedding",
      size_bytes: 1_288_490_189,
      recommended: true,
    },
    {
      provider: "lmstudio",
      base_url: "http://127.0.0.1:1234/v1",
      model: "qwen2.5-7b-instruct",
      kind: "chat",
      size_bytes: 503_316_480,
    },
  ],
};

function mountPanel() {
  const queryClient = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <AntApp>
        <ToastApiBinding />
        <ModelsPanel />
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("v3.16 W3: LocalModelProbeCard & ModelsPanel prefill", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_EMPTY);
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue({
      library_name: "demo",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 10,
        drifted_docs: 0,
        concepts: 2,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("sorts chat models before embedding models, renders metadata, and supports re-probe", async () => {
    vi.mocked(apiClient.probeLocalModels).mockResolvedValue(PROBE_BOTH);
    const user = userEvent.setup();
    mountPanel();

    const probeCard = await screen.findByTestId("local-model-probe-card");
    const panel = screen.getByTestId("settings-models-panel");
    expect(panel.firstElementChild).toBe(probeCard);

    await screen.findByText("qwen2.5-7b-instruct");
    expect(within(probeCard).getByText("bge-m3")).toBeTruthy();
    expect(within(probeCard).getByText("推荐")).toBeTruthy();
    expect(within(probeCard).getByText("1.2 GB")).toBeTruthy();
    expect(within(probeCard).getByText("480 MB")).toBeTruthy();
    expect(within(probeCard).getByText("LM Studio http://127.0.0.1:1234/v1")).toBeTruthy();
    expect(within(probeCard).getByText("Ollama http://127.0.0.1:11434/v1")).toBeTruthy();
    expect(within(probeCard).queryByTestId("btn-copy-ollama-pull")).toBeNull();

    const fillButtons = within(probeCard).getAllByRole("button", { name: "一键填入" });
    expect(fillButtons[0]?.getAttribute("data-testid")).toBe(
      "btn-fill-local-model-chat-qwen2.5-7b-instruct",
    );
    expect(fillButtons[1]?.getAttribute("data-testid")).toBe(
      "btn-fill-local-model-embedding-bge-m3",
    );

    await user.click(screen.getByTestId("btn-probe-local-models"));
    await waitFor(() => expect(apiClient.probeLocalModels).toHaveBeenCalledTimes(2));
  });

  it("prefills chat & embedding ModelSlotCard drafts without bypassing dirty/save flow", async () => {
    vi.mocked(apiClient.probeLocalModels).mockResolvedValue(PROBE_BOTH);
    vi.mocked(apiClient.updateAiModels).mockResolvedValue({
      models: AI_STATUS_EMPTY.models,
      ai_models_config: {
        default_model: {
          base_url: "http://127.0.0.1:1234/v1",
          model: "qwen2.5-7b-instruct",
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
      embedding_index_enabled: true,
    });

    const user = userEvent.setup();
    mountPanel();

    const fillChatBtn = await screen.findByTestId("btn-fill-local-model-chat-qwen2.5-7b-instruct");
    await user.click(fillChatBtn);

    expect((screen.getByTestId("default-model-base-url") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:1234/v1",
    );
    expect((screen.getByTestId("default-model-name") as HTMLInputElement).value).toBe(
      "qwen2.5-7b-instruct",
    );
    expect(
      screen.getByText("已填入下方「对话模型」配置，点击该卡片右上角保存按钮生效。"),
    ).toBeTruthy();

    const saveChatBtn = screen.getByTestId("btn-save-default-model") as HTMLButtonElement;
    expect(saveChatBtn.disabled).toBe(false);

    await user.click(screen.getByTestId("btn-fill-local-model-embedding-bge-m3"));
    expect((screen.getByTestId("embedding-model-base-url") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:11434/v1",
    );
    expect((screen.getByTestId("embedding-model-name") as HTMLInputElement).value).toBe("bge-m3");
    expect(
      screen.getByText(
        "已填入下方「向量模型（Embedding）」配置，点击该卡片右上角保存按钮即可开启语义搜索。",
      ),
    ).toBeTruthy();

    await user.click(screen.getByTestId("btn-save-embedding-model"));
    await waitFor(() => {
      expect(apiClient.updateAiModels).toHaveBeenCalledWith({
        overrides: {
          embedding: {
            base_url: "http://127.0.0.1:11434/v1",
            model: "bge-m3",
          },
        },
      });
    });
  });

  it("shows non-blocking empty/error guidance and copies ollama pull bge-m3 command", async () => {
    vi.mocked(apiClient.probeLocalModels).mockRejectedValue(new Error("ECONNREFUSED"));
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    mountPanel();

    const probeCard = await screen.findByTestId("local-model-probe-card");
    await waitFor(() => {
      expect(
        within(probeCard).getByText(
          "未检测到运行中的 Ollama 或 LM Studio，你仍可在下方手动填写任意 OpenAI 兼容接口地址",
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByTestId("settings-models-error")).toBeNull();
    expect(screen.getByTestId("ai-chat-model-card")).toBeTruthy();
    expect(screen.getByTestId("ai-embedding-model-card")).toBeTruthy();

    await user.click(screen.getByTestId("btn-copy-ollama-pull"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("ollama pull bge-m3"));
  });
});
