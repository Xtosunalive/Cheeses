// @vitest-environment happy-dom
import { McpPanel } from "@/features/settings/McpPanel";
import { McpPreviewQueryCard } from "@/features/settings/McpPreviewQueryCard";
import { buildQuickConnectPayloads } from "@/features/settings/McpQuickConnectCard";
import { apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { ToastApiBinding } from "@/lib/toast";
import type {
  GetAccessPolicyResponse,
  McpConnectionInfoResponse,
  McpSearchMemoryOutput,
  McpTokenCreatedResponse,
} from "@cheeses/shared";
import { MCP_TOOL_NAMES } from "@cheeses/shared";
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
    getConnectionInfo: vi.fn(),
    listTokens: vi.fn(),
    createToken: vi.fn(),
    revokeToken: vi.fn(),
    checkAnswerable: vi.fn(),
    getSecuritySettings: vi.fn(),
    getAiStatus: vi.fn(),
    getAuditLogs: vi.fn(),
    listDomains: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
    getDocumentsTree: vi.fn(),
    getSettings: vi.fn(),
  },
}));

vi.mock("@/lib/api-client-v38", () => ({
  v38ApiClient: {
    previewMcpQuery: vi.fn(),
    previewMcpMemory: vi.fn(),
  },
}));

const BASE_INFO: McpConnectionInfoResponse = {
  token_masked: "chs_••••••••••••1234",
  stdio_config: {
    type: "stdio",
    command: "node",
    args: ["apps/server/src/mcp-stdio.ts"],
    env: { CHEESES_MCP_BEARER_TOKEN: "masked", CHEESES_LIBRARY_DIR: "/vault/demo" },
  },
  http_config: {
    type: "streamable_http",
    url: "http://127.0.0.1:3100/mcp",
    headers: { Authorization: "Bearer masked" },
  },
  authorized_domains_count: 0,
  authorized_concepts_count: 0,
  tools: [...MCP_TOOL_NAMES],
};

const POLICY_WITH_DIRS: GetAccessPolicyResponse = {
  access_policy: {
    mcp_exposure: { allowed_domain_ids: [] },
    passage_exposure: { enabled: true, allowed_dir_prefixes: ["工程复盘", "运维手册"] },
  },
  migrated_from_legacy: false,
  ontology_version: 2,
};

const MEMORY_OUTPUT: McpSearchMemoryOutput = {
  items: [
    {
      recall_route: "concept",
      concept_id: "c-1",
      concept_name: "Redis 缓存雪崩",
      document_id: "doc-1",
      relative_path: "工程复盘/Redis事故.md",
      locator: "L12-L20",
      resolved_locator: "第 12–20 行",
      start_line: 12,
      end_line: 20,
      excerpt: "通过多级缓存与随机过期时间缓解雪崩。",
      truncated: false,
      freshness: "fresh",
      retrieval_status: "exact",
      degraded_reason: null,
      content_trust: "untrusted_source_excerpt",
      source_type: "user_note",
    },
    {
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-2",
      relative_path: "运维手册/应急预案.md",
      locator: "L5-L9",
      start_line: 5,
      end_line: 9,
      excerpt: "限流降级开关位于网关配置中心。",
      truncated: false,
      freshness: "fresh",
      retrieval_status: "exact",
      degraded_reason: null,
      content_trust: "untrusted_source_excerpt",
      source_type: "user_note",
    },
  ],
  total: 2,
  truncated: false,
  retrieval_status: "exact",
  degraded_reason: null,
  route_statuses: [
    { recall_route: "concept", retrieval_status: "exact", degraded_reason: null },
    { recall_route: "passage", retrieval_status: "exact", degraded_reason: null },
  ],
  content_trust: "untrusted_source_excerpt",
  source_type: "user_note",
  correlation_id: "corr-1",
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("v3.16 W3 MCP 30s onboarding slice", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValue(BASE_INFO);
    vi.mocked(apiClient.listTokens).mockResolvedValue({ tokens: [] });
    vi.mocked(apiClient.listDomains).mockResolvedValue({ domains: [], ontology_version: 2 });
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(POLICY_WITH_DIRS);
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      tree: [],
      items: [],
      total: 0,
      drifted_count: 0,
    });
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      ontology_version: 2,
      ignore_paths: [],
      watcher_enabled: true,
    });
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue({
      pii: {
        enabled_for_cloud: true,
        mode: "redact_and_restore",
        builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: true },
        custom_items: [],
        allowlist: [],
      },
      audit_retention_days: 90,
      mcp_token_masked: "chs_••••••••••••1234",
    });
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "cloud_api",
      embedding_egress: "cloud_api",
    });
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue({
      items: [],
      total: 0,
      retention_days: 90,
    });
    vi.mocked(v38ApiClient.previewMcpMemory).mockResolvedValue(MEMORY_OUTPUT);
    vi.mocked(v38ApiClient.previewMcpQuery).mockResolvedValue({
      enabled: true,
      allowed_dir_prefixes: ["工程复盘"],
      detail_level: "l1",
      total: 0,
      truncated: false,
      items: [],
      content_trust: "untrusted_source_excerpt",
      source_type: "user_note",
      correlation_id: "corr-q-1",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("builds quick connect payloads with placeholder by default and safe quoting for tokenOverride", () => {
    const placeholderPayloads = buildQuickConnectPayloads(BASE_INFO);
    expect(placeholderPayloads.cliCommand).toContain("<YOUR_MCP_TOKEN>");
    expect(placeholderPayloads.mcpJsonText).toContain("<YOUR_MCP_TOKEN>");
    expect(placeholderPayloads.stdioCommand).toContain("<YOUR_MCP_TOKEN>");

    const specialToken = "chs_tok'with$special chars";
    const overridePayloads = buildQuickConnectPayloads(BASE_INFO, specialToken);
    expect(overridePayloads.cliCommand).toContain(
      "'Authorization: Bearer chs_tok'\\''with$special chars'",
    );
    expect(JSON.parse(overridePayloads.mcpJsonText).mcpServers.cheeses.headers.Authorization).toBe(
      `Bearer ${specialToken}`,
    );
    expect(overridePayloads.stdioCommand).toContain(
      "CHEESES_MCP_BEARER_TOKEN='chs_tok'\\''with$special chars'",
    );
  });

  it("supports 0-domain token creation, one-time command modal, and 3-step guide completion", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      get: () => ({ writeText }),
      configurable: true,
    });

    const createdRes: McpTokenCreatedResponse = {
      token: "chs_live_zero_domain_9999",
      info: {
        token_id: "tok-zero-1",
        name: "Claude Code 本地",
        scoped_domain_ids: [],
        status: "active",
        created_at: "2027-01-02T10:00:00Z",
        last_used_at: null,
      },
      stdio_config: BASE_INFO.stdio_config,
      http_config: BASE_INFO.http_config,
    };
    let createdFlag = false;
    vi.mocked(apiClient.listTokens).mockImplementation(async () => ({
      tokens: createdFlag ? [createdRes.info] : [],
    }));
    vi.mocked(apiClient.createToken).mockImplementationOnce(async () => {
      createdFlag = true;
      return createdRes;
    });

    const onOpenPassageDocument = vi.fn();
    render(
      <Harness>
        <McpPanel onOpenPassageDocument={onOpenPassageDocument} />
      </Harness>,
    );

    const guide = await screen.findByTestId("mcp-3step-guide");
    expect(within(guide).getByTestId("mcp-3step-item-1").getAttribute("data-step-done")).toBe(
      "true",
    );
    expect(within(guide).getByTestId("mcp-3step-item-2").getAttribute("data-step-done")).toBe(
      "false",
    );
    expect(within(guide).getByTestId("mcp-3step-item-3").getAttribute("data-step-done")).toBe(
      "false",
    );

    expect(screen.getByTestId("mcp-token-create-no-domains").textContent).toContain(
      "不选概念分组即可生成仅访问已开放目录的只读令牌",
    );

    await user.type(screen.getByTestId("mcp-token-name-input"), "Claude Code 本地");
    await user.click(screen.getByTestId("btn-create-mcp-token"));

    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.createToken).mock.calls[0]?.[0]).toMatchObject({
      name: "Claude Code 本地",
      scoped_domain_ids: [],
    });

    const modal = await screen.findByTestId("mcp-token-created-modal");
    expect(within(modal).getByTestId("mcp-token-once-payload").textContent).toContain(
      "chs_live_zero_domain_9999",
    );
    expect(within(modal).getByTestId("mcp-token-once-scope").textContent).toContain(
      "可访问目录：工程复盘、运维手册（只读）",
    );

    await user.click(within(modal).getByTestId("btn-copy-token-once-payload"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(within(modal).getByTestId("btn-copy-token-once-payload").textContent).toContain(
      "已复制",
    );

    await user.click(
      within(within(modal).getByTestId("mcp-token-once-tabs")).getByText(".mcp.json 配置"),
    );
    expect(within(modal).getByTestId("mcp-token-once-payload").textContent).toContain(
      '"mcpServers"',
    );

    await user.click(within(modal).getByTestId("btn-close-created-token"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("mcp-token-created-modal")).toBeNull();
    });

    await waitFor(() =>
      expect(within(guide).getByTestId("mcp-3step-item-2").getAttribute("data-step-done")).toBe(
        "true",
      ),
    );
    expect(screen.getByTestId("mcp-token-item-tok-zero-1").textContent).toContain(
      "可访问目录：工程复盘、运维手册（只读）",
    );

    await user.type(screen.getByTestId("mcp-preview-query-input"), "Redis 雪崩");
    await user.click(screen.getByTestId("btn-mcp-preview-search"));

    await waitFor(() =>
      expect(v38ApiClient.previewMcpMemory).toHaveBeenCalledWith(
        { query: "Redis 雪崩", limit: 10 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(within(guide).getByTestId("mcp-3step-item-3").getAttribute("data-step-done")).toBe(
      "true",
    );

    const memoryList = await screen.findByTestId("mcp-memory-result-list");
    expect(memoryList.textContent).toContain("工程复盘/Redis事故.md");
    expect(memoryList.textContent).toContain("概念证据");
    expect(memoryList.textContent).toContain("第 12–20 行");
    expect(memoryList.textContent).toContain("原文片段");

    await user.click(screen.getByTestId("mcp-memory-open-doc-1-12"));
    expect(onOpenPassageDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "all",
        documentId: "doc-1",
        startLine: 12,
        endLine: 20,
        passageId: "concept:doc-1:12-20",
      }),
    );
  });

  it("restores all mode, re-queries preview-memory, and restores scroll & focus on return snapshot", async () => {
    const onReturnConsumed = vi.fn();
    render(
      <Harness>
        <div data-testid="settings-content-scroll" style={{ height: 240, overflowY: "auto" }}>
          <McpPreviewQueryCard
            pendingReturnSnapshot={{
              accountId: "acc-1",
              libraryId: "lib-1",
              libraryGeneration: 1,
              mode: "all",
              documentId: "doc-1",
              startLine: 12,
              queryInput: "Redis 草稿词",
              submittedQuery: "Redis 雪崩",
              detailLevel: "l1",
              scrollTop: 180,
              targetPassageId: "concept:doc-1:12-20",
            }}
            onReturnConsumed={onReturnConsumed}
            onOpenPassageDocument={vi.fn()}
          />
        </div>
      </Harness>,
    );

    await waitFor(() =>
      expect(v38ApiClient.previewMcpMemory).toHaveBeenCalledWith(
        { query: "Redis 雪崩", limit: 10 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(v38ApiClient.previewMcpQuery).not.toHaveBeenCalled();
    expect(onReturnConsumed).toHaveBeenCalledTimes(1);
    const modeSwitch = screen.getByTestId("mcp-test-mode-switch");
    expect(modeSwitch.querySelector(".ant-segmented-item-selected")?.textContent).toBe("全部");
    expect((screen.getByTestId("mcp-preview-query-input") as HTMLInputElement).value).toBe(
      "Redis 草稿词",
    );
    const focusedCard = await screen.findByTestId("mcp-memory-item-doc-1-12");
    expect(focusedCard.getAttribute("data-focused")).toBe("true");
    expect(document.activeElement).toBe(screen.getByTestId("mcp-memory-open-doc-1-12"));
    expect(screen.getByTestId("settings-content-scroll").scrollTop).toBe(180);
  });

  it("switches to passage mode automatically when pendingReturnSnapshot is provided", async () => {
    render(
      <Harness>
        <McpPreviewQueryCard
          pendingReturnSnapshot={{
            accountId: "acc-1",
            libraryId: "lib-1",
            libraryGeneration: 1,
            documentId: "doc-1",
            startLine: 1,
            queryInput: "网关配置",
            submittedQuery: "网关配置",
            detailLevel: "l1",
            scrollTop: 0,
            targetPassageId: "p-1",
          }}
        />
      </Harness>,
    );

    await waitFor(() =>
      expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledWith(
        { query: "网关配置", detail_level: "l1", limit: 10, offset: 0 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    const modeSwitch = screen.getByTestId("mcp-test-mode-switch");
    expect(modeSwitch.querySelector(".ant-segmented-item-selected")?.textContent).toBe("片段");
  });
});
