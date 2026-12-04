// @vitest-environment happy-dom
import { ModelsMcpPanel } from "@/features/settings/ModelsMcpPanel";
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

function Harness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <ModelsMcpPanel />
      </QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC settings → 模型、MCP 与日志 panel (ADR-054① / 契约 07 §1.2)", () => {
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

  it("renders per-task model rows with masked key status and tests connectivity with success/error feedback", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const discoveryRow = await screen.findByTestId("ai-model-row-discovery");
    expect(discoveryRow.textContent).toContain("qwen2.5:14b");
    expect(discoveryRow.textContent).toContain("密钥已配");

    const clusteringRow = screen.getByTestId("ai-model-row-clustering");
    expect(clusteringRow.getAttribute("data-task-enabled")).toBe("false");
    expect(clusteringRow.textContent).toContain("未配置");

    // MCP 卡 2 归 M10，本期不渲染
    expect(screen.queryByText("本机 Bearer 令牌")).toBeNull();

    // 测试连通成功：就近反馈延迟
    await user.click(screen.getByTestId("btn-test-model-discovery"));
    expect(await screen.findByTestId("ai-model-test-ok-discovery")).not.toBeNull();
    await waitFor(() => expect(apiClient.testAiModel).toHaveBeenCalledWith({ task: "discovery" }));

    // 失败：展示后端错误与出错键位，绝不静默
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

  it("renders the unified audit flow with category filter, retention select and migrated calibrate/rebuild actions", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const panel = await screen.findByTestId("audit-logs-panel");
    expect(panel).not.toBeNull();
    expect(screen.getByTestId("audit-category-filter")).not.toBeNull();
    expect(screen.getByTestId("audit-retention-select")).not.toBeNull();

    const items = await screen.findAllByTestId("audit-log-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("data-category")).toBe("sync");
    expect(items[1]?.getAttribute("data-category")).toBe("llm_call");
    // 同步条目沿用随迁的触发文案映射
    expect(items[0]?.textContent).toContain("自动同步");

    // 类别筛选：点击「同步」后按 category=sync 重新查询（限定在筛选器内避免命中条目标签）
    await user.click(within(screen.getByTestId("audit-category-filter")).getByText("同步"));
    await waitFor(() => expect(apiClient.getAuditLogs).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.getAuditLogs).mock.calls[1]?.[0]).toMatchObject({
      category: "sync",
    });

    // 兜底维护入口自顶栏迁入（文案保留）
    expect(screen.getByTestId("action-calibrate").textContent).toContain("立即校准");
    expect(screen.getByTestId("action-rebuild-index").textContent).toContain("重建搜索索引");
    await user.click(screen.getByTestId("action-calibrate"));
    await waitFor(() => expect(apiClient.scanLibrary).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId("action-rebuild-index"));
    expect(await screen.findByText("确认重建本地搜索索引？")).not.toBeNull();
    // AntD Button 两字自动插空格（「重 建」），用锚定正则避免命中触发钮「重建搜索索引」
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /^重\s*建$/, hidden: true }))[0]!,
    );
    await waitFor(() => expect(apiClient.rebuildIndex).toHaveBeenCalledTimes(1));
  });
});
