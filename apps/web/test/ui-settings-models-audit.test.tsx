// @vitest-environment happy-dom
import { LogsPanel } from "@/features/settings/LogsPanel";
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type {
  AiStatusResponse,
  AuditEntriesResponse,
  AuditLogsResponse,
  SecuritySettingsResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    getSecuritySettings: vi.fn(),
    getAiStatus: vi.fn(),
    testAiModel: vi.fn(),
    getAuditLogs: vi.fn(),
    getAuditEntries: vi.fn(),
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    updateAuditRetention: vi.fn(),
  },
}));

const SECURITY: SecuritySettingsResponse = {
  pii: {
    enabled_for_cloud: true,
    mode: "redact_and_restore",
    builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: true },
    custom_items: [],
    allowlist: [],
  },
  audit_retention_days: 90,
  mcp_token_masked: "chs_••••••••••••8f2a",
};

const AI_STATUS: AiStatusResponse = {
  models: [
    {
      task: "chat",
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_var: "CHEESES_AI_CHAT_API_KEY_VAR",
      api_key_configured: true,
      enabled: true,
    },
  ],
  ai_models_config: {
    default_model: {
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key_configured: true,
      api_key_masked: "sk-••••9f2a",
    },
    overrides: {},
  },
  last_run: null,
  pending_delta_docs_count: 3,
};

const AUDIT_LOGS: AuditLogsResponse = {
  items: [
    {
      source: "sync",
      id: 7,
      category: "sync",
      operation: "watcher",
      provider: "",
      status: "ok",
      summary: "自动同步：更新 1 篇文档",
      created_at: "2026-12-03T10:00:00Z",
      duration_ms: 420,
    },
    {
      source: "ai",
      id: 3,
      category: "llm_call",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "qwen2.5:14b",
      status: "ok",
      summary: "发现任务：处理 2 篇文档",
      created_at: "2026-12-03T11:00:00Z",
      duration_ms: 3000,
    },
  ],
  total: 2,
  retention_days: 90,
};

const SYSTEM_STATUS: SystemStatusResponse = {
  library_name: "demo",
  ontology_version: 1,
  last_synced_at: null,
  watcher_enabled: true,
  git_available: false,
  counts: {
    docs: 114,
    drifted_docs: 0,
    concepts: 20,
    pending_concepts: 0,
    invalid_concepts: 0,
    relations: 4,
  },
  recent_sync_events: [],
  load_error: null,
};

const AUDIT_ENTRIES: AuditEntriesResponse = {
  items: [
    {
      seq: 4,
      actor_user_id: "u-owner",
      actor_role: "owner",
      action_id: "concept.update",
      risk_tier: "L1",
      target_ref: "c-kafka",
      outcome: "ok",
      detail_summary: "更新概念",
      created_at: "2026-12-29T10:00:00Z",
    },
    {
      seq: 3,
      actor_user_id: "u-owner",
      actor_role: "owner",
      action_id: "internal.new_action",
      risk_tier: "L2",
      target_ref: "target",
      outcome: "ok",
      detail_summary: "未登记操作",
      created_at: "2026-12-29T09:00:00Z",
    },
  ],
  total: 1,
  scope: "owner_all",
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC settings → 模型 & 运行日志 independent panels (ADR-054① / ADR-056 / ADR-064)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS);
    vi.mocked(apiClient.getAuditLogs).mockReset();
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue(AUDIT_LOGS);
    vi.mocked(apiClient.getAuditEntries).mockReset();
    vi.mocked(apiClient.getAuditEntries).mockResolvedValue(AUDIT_ENTRIES);
    vi.mocked(apiClient.getSystemStatus).mockReset();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(SYSTEM_STATUS);
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.testAiModel).mockReset();
    vi.mocked(apiClient.testAiModel).mockResolvedValue({
      ok: true,
      provider: "ollama",
      model: "qwen2.5:14b",
      latency_ms: 812,
    });
    vi.mocked(apiClient.scanLibrary).mockReset();
    vi.mocked(apiClient.scanLibrary).mockResolvedValue({
      scanned_docs: 3,
      drifted_count: 0,
      auto_removed_docs: [],
      auto_removed_concepts: [],
      auto_moved_docs: [],
      auto_cleaned_relations: [],
      invalid_concepts: [],
      pending_count: 0,
    });
    vi.mocked(apiClient.rebuildIndex).mockReset();
    vi.mocked(apiClient.rebuildIndex).mockResolvedValue({
      concepts_count: 2,
      relations_count: 1,
      documents_count: 3,
      auto_removed_concepts: [],
      auto_cleaned_relations: [],
      ontology_version: 5,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("ModelsPanel renders chat and embedding model cards with masked key status and tests connectivity", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <ModelsPanel />
      </Harness>,
    );

    const chatNameInput = (await screen.findByTestId("default-model-name")) as HTMLInputElement;
    expect(chatNameInput.value).toBe("qwen2.5:14b");
    const chatApiKeyInput = screen.getByTestId("default-model-api-key") as HTMLInputElement;
    expect(chatApiKeyInput.placeholder).toContain("sk-••••9f2a");

    const modelsPanel = screen.getByTestId("settings-models-panel");
    expectSettingsPanelBlocks(modelsPanel, [
      ["ai-chat-model-card", "对话模型"],
      ["ai-embedding-model-card", "向量模型（Embedding）"],
    ]);
    const chatCard = within(modelsPanel).getByTestId("ai-chat-model-card");
    const embeddingCard = within(modelsPanel).getByTestId("ai-embedding-model-card");
    expect(within(chatCard).getByTestId("default-model-name")).toBe(chatNameInput);
    expect(within(chatCard).queryByTestId("embedding-model-name")).toBeNull();
    expect(within(embeddingCard).getByTestId("embedding-model-name")).not.toBeNull();
    expect(within(embeddingCard).queryByTestId("default-model-name")).toBeNull();

    expect(screen.queryByTestId("audit-logs-panel")).toBeNull();

    await user.click(screen.getByTestId("btn-test-model-chat"));
    expect(await screen.findByTestId("ai-model-test-ok-chat")).not.toBeNull();
    await waitFor(() => expect(apiClient.testAiModel).toHaveBeenCalledWith({ task: "chat" }));

    vi.mocked(apiClient.testAiModel).mockRejectedValueOnce(
      new (await import("@/lib/api-client")).ApiClientError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型端点不可达",
      ),
    );
    await user.click(screen.getByTestId("btn-test-model-chat"));
    const errorLine = await screen.findByTestId("ai-model-test-error-chat");
    expect(errorLine.textContent).toContain("模型端点不可达");
  });

  it("LogsPanel renders unified audit flow, category filter, retention select and calibrate/rebuild actions", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <LogsPanel />
      </Harness>,
    );

    const panel = await screen.findByTestId("audit-logs-panel");
    expect(panel).not.toBeNull();
    expect(screen.queryByTestId("ai-models-card")).toBeNull();

    // ADR-064 + ADR-067 + M15：运行维护 → 文件同步 → AI 审计 → 审计链完整性
    const logsPanel = screen.getByTestId("settings-logs-panel");
    expectSettingsPanelBlocks(logsPanel, [
      ["audit-operations-card", "操作记录"],
      ["audit-maintenance-card", "运行维护"],
      ["audit-sync-card", "文件同步"],
      ["audit-logs-panel", "AI 审计"],
      ["audit-chain-card", "审计链完整性"],
    ]);
    // ADR-066：维护动作归「运行维护」卡；保留天数控制流水列表，随「运行流水」卡卡头
    const maintenanceCard = within(logsPanel).getByTestId("audit-maintenance-card");
    const flowCard = within(logsPanel).getByTestId("audit-logs-panel");
    const calibrateButton = within(maintenanceCard).getByTestId("action-calibrate");
    const rebuildButton = within(maintenanceCard).getByTestId("action-rebuild-index");
    expect(within(flowCard).getByTestId("audit-retention-select")).not.toBeNull();
    expect(within(maintenanceCard).queryByTestId("audit-retention-select")).toBeNull();
    expect(within(maintenanceCard).queryByTestId("audit-category-filter")).toBeNull();
    expect(within(flowCard).getByTestId("audit-category-filter")).not.toBeNull();
    expect(within(panel).queryByTestId("action-calibrate")).toBeNull();
    expect(within(panel).queryByTestId("action-rebuild-index")).toBeNull();

    // ADR-063 删除优先：两个维护按钮上的陪衬图标已删，只保留文字
    expect(within(calibrateButton).queryByRole("img")).toBeNull();
    expect(within(rebuildButton).queryByRole("img")).toBeNull();
    expect(calibrateButton.textContent).toContain("立即校准");
    expect(rebuildButton.textContent).toContain("重建搜索索引");

    expect(screen.getByTestId("audit-category-filter")).not.toBeNull();
    expect(screen.getByTestId("audit-retention-select")).not.toBeNull();

    // ADR-067：sync 条目只归「文件同步」卡，AI 条目只归「AI 审计」卡
    const operationItems = await within(logsPanel).findAllByTestId("audit-operation-item");
    expect(operationItems).toHaveLength(2);
    expect(operationItems[0]?.textContent).toContain("更新概念");
    expect(operationItems[1]?.textContent).toContain("系统操作");
    expect(operationItems[1]?.textContent).not.toContain("internal.new_action");
    const syncCard = within(logsPanel).getByTestId("audit-sync-card");
    const syncItems = await within(syncCard).findAllByTestId("audit-log-item");
    expect(syncItems).toHaveLength(1);
    expect(syncItems[0]?.getAttribute("data-category")).toBe("sync");
    expect(syncItems[0]?.textContent).toContain("自动同步");
    const aiItems = await within(flowCard).findAllByTestId("audit-log-item");
    expect(aiItems).toHaveLength(1);
    expect(aiItems[0]?.getAttribute("data-category")).toBe("llm_call");

    // 子类筛选为客户端过滤：点击不再触发额外 API 请求
    await user.click(within(screen.getByTestId("audit-category-filter")).getByText("AI 调用"));
    await waitFor(() => expect(apiClient.getAuditLogs).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId("action-calibrate"));
    await waitFor(() => expect(apiClient.scanLibrary).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId("action-rebuild-index"));
    expect(await screen.findByText("确认重建本地搜索索引？")).not.toBeNull();
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /^重\s*建$/, hidden: true }))[0]!,
    );
    await waitFor(() => expect(apiClient.rebuildIndex).toHaveBeenCalledTimes(1));
  });
});
