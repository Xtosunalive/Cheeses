// @vitest-environment happy-dom
import { LogsPanel } from "@/features/settings/LogsPanel";
import { ModelsPanel } from "@/features/settings/ModelsPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type {
  AiStatusResponse,
  AuditLogsResponse,
  SecuritySettingsResponse,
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

  it("ModelsPanel renders per-task model rows with masked key status and tests connectivity", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <ModelsPanel />
      </Harness>,
    );

    const discoveryRow = await screen.findByTestId("ai-model-row-discovery");
    expect(discoveryRow.textContent).toContain("qwen2.5:14b");
    expect(discoveryRow.textContent).toContain("密钥已配");

    // ADR-064 一卡一类：统一默认模型 → 各任务模型，两卡各带卡名
    const modelsPanel = screen.getByTestId("settings-models-panel");
    expectSettingsPanelBlocks(modelsPanel, [
      ["ai-default-model-card", "统一默认模型"],
      ["ai-models-card", "各任务模型"],
    ]);
    // 默认模型表单只归第一张卡，任务行只归第二张卡
    const defaultModelCard = within(modelsPanel).getByTestId("ai-default-model-card");
    const taskModelsCard = within(modelsPanel).getByTestId("ai-models-card");
    expect(within(defaultModelCard).getByTestId("default-model-name")).not.toBeNull();
    expect(within(defaultModelCard).queryByTestId("ai-model-row-discovery")).toBeNull();
    expect(within(taskModelsCard).getByTestId("ai-model-row-discovery")).toBe(discoveryRow);
    expect(within(taskModelsCard).queryByTestId("default-model-name")).toBeNull();

    const clusteringRow = screen.getByTestId("ai-model-row-clustering");
    expect(clusteringRow.getAttribute("data-task-enabled")).toBe("false");
    expect(clusteringRow.textContent).toContain("未配置");

    expect(screen.queryByTestId("audit-logs-panel")).toBeNull();

    await user.click(screen.getByTestId("btn-test-model-discovery"));
    expect(await screen.findByTestId("ai-model-test-ok-discovery")).not.toBeNull();
    await waitFor(() => expect(apiClient.testAiModel).toHaveBeenCalledWith({ task: "discovery" }));

    vi.mocked(apiClient.testAiModel).mockRejectedValueOnce(
      new (await import("@/lib/api-client")).ApiClientError(
        502,
        "AI_ENDPOINT_ERROR",
        "模型端点不可达",
      ),
    );
    await user.click(screen.getByTestId("btn-test-model-discovery"));
    const errorLine = await screen.findByTestId("ai-model-test-error-discovery");
    expect(errorLine.textContent).toContain("模型端点不可达");
    expect(errorLine.textContent).toContain("CHEESES_AI_DISCOVERY");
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
