// @vitest-environment happy-dom
import { AiDiscoveryPanel } from "@/features/settings/AiDiscoveryPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { AiStatusResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
    runAiDiscovery: vi.fn(),
    updateAiPreferences: vi.fn(),
  },
}));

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
      task: "clustering",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
    },
    {
      task: "wiki",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
    },
  ],
  last_run: null,
  pending_delta_docs_count: 3,
  ai_preferences: {
    enable_synonym_clustering: true,
    enable_relation_candidates: true,
    discovery_prompt_prefix: "",
    wiki_prompt_prefix: "",
  },
};

const AI_STATUS_SLOT_DISABLED: AiStatusResponse = {
  ...AI_STATUS_READY,
  models: AI_STATUS_READY.models.map((slot) =>
    slot.task === "discovery" ? { ...slot, enabled: false, api_key_configured: false } : slot,
  ),
};

const DISCOVERY_RESULT = {
  run_id: "run-1",
  status: "completed",
  processed_docs: 2,
  pending_concepts_added: 4,
  clusters_added: 1,
  pending_relations_added: 2,
  pii_redacted_count: 1,
  pii_skipped_count: 0,
  filtered_hallucination_count: 0,
} as const;

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC settings → AI 发现与编译 panel (M9 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_READY);
    vi.mocked(apiClient.runAiDiscovery).mockReset();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({ ...DISCOVERY_RESULT });
    vi.mocked(apiClient.updateAiPreferences).mockReset();
    vi.mocked(apiClient.updateAiPreferences).mockImplementation(async (patch) => ({
      ai_preferences: { ...AI_STATUS_READY.ai_preferences, ...patch },
    }));
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders exactly the three M9 cards (发现状态 / 策略开关 / 自定义提示词前缀)", async () => {
    render(
      <Harness>
        <AiDiscoveryPanel />
      </Harness>,
    );

    expect(screen.getByTestId("settings-ai-discovery-panel")).not.toBeNull();
    // 等状态数据就绪后再断言三张卡齐全
    expect(await screen.findByTestId("btn-run-incremental-discovery")).not.toBeNull();
    expect(screen.getByTestId("ai-status-card")).not.toBeNull();
    expect(screen.getByTestId("ai-preferences-card")).not.toBeNull();
    expect(screen.getByTestId("ai-prompt-prefix-card")).not.toBeNull();

    expect(screen.getByTestId("ai-status-pending-delta").textContent).toContain("3 篇");
    expect(screen.getByTestId("ai-status-last-run").textContent).toContain("尚未运行");
    // 0 明文密钥：本页不出现任何模型密钥信息（密钥归「模型」页）
    expect(screen.queryByTestId("ai-models-card")).toBeNull();
  });

  it("btn-run-incremental-discovery calls runAiDiscovery with incremental scope and toasts the result counts", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <AiDiscoveryPanel />
      </Harness>,
    );

    const button = await screen.findByTestId("btn-run-incremental-discovery");
    expect(button.getAttribute("disabled")).toBeNull();
    await user.click(button);

    await waitFor(() =>
      expect(apiClient.runAiDiscovery).toHaveBeenCalledWith({ scope: "incremental_authorized" }),
    );
    const toast = await screen.findByTestId("app-toast");
    expect(toast.textContent).toContain("发现完成");
    expect(toast.textContent).toContain("新增待确认概念 4 条");
    expect(toast.textContent).toContain("归并建议 1 组");
    expect(toast.textContent).toContain("候选关系 2 条");
  });

  it("disables the incremental discovery button with a slot hint when the discovery model is not configured", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_SLOT_DISABLED);
    const user = userEvent.setup();
    render(
      <Harness>
        <AiDiscoveryPanel />
      </Harness>,
    );

    const button = await screen.findByTestId("btn-run-incremental-discovery");
    expect(button.getAttribute("disabled")).not.toBeNull();
    expect(screen.getByTestId("ai-discovery-slot-disabled-hint").textContent).toContain(
      "发现模型未配置",
    );

    await user.click(button);
    expect(apiClient.runAiDiscovery).not.toHaveBeenCalled();
  });

  it("pref-switch-synonym sends a single-field patch { enable_synonym_clustering: false } on toggle", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <AiDiscoveryPanel />
      </Harness>,
    );

    const synonymSwitch = await screen.findByTestId("pref-switch-synonym");
    expect(synonymSwitch.getAttribute("aria-checked")).toBe("true");
    await user.click(synonymSwitch);

    await waitFor(() =>
      expect(apiClient.updateAiPreferences).toHaveBeenCalledWith({
        enable_synonym_clustering: false,
      }),
    );
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 单一变更来源：本次切换绝不夹带其他字段
    expect(apiClient.updateAiPreferences).toHaveBeenCalledTimes(1);
  });

  it("btn-save-ai-preferences persists the edited discovery prompt prefix only when dirty", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <AiDiscoveryPanel />
      </Harness>,
    );

    const saveButton = await screen.findByTestId("btn-save-ai-preferences");
    expect(saveButton.getAttribute("disabled")).not.toBeNull();

    const input = screen.getByTestId("ai-discovery-prefix-input");
    await user.type(input, "优先使用论文原文措辞");

    expect(screen.getByTestId("btn-save-ai-preferences").getAttribute("disabled")).toBeNull();
    await user.click(screen.getByTestId("btn-save-ai-preferences"));

    await waitFor(() =>
      expect(apiClient.updateAiPreferences).toHaveBeenCalledWith({
        discovery_prompt_prefix: "优先使用论文原文措辞",
        wiki_prompt_prefix: "",
      }),
    );
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 保存成功后基线更新：按钮回到不可点（无未保存修改）
    await waitFor(() =>
      expect(screen.getByTestId("btn-save-ai-preferences").getAttribute("disabled")).not.toBeNull(),
    );
  });
});
