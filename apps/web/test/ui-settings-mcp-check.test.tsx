// @vitest-environment happy-dom
import { McpPanel } from "@/features/settings/McpPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { CheckAnswerableResponse, McpConnectionInfoResponse } from "@cheeses/shared";
import { MCP_TOOL_NAMES } from "@cheeses/shared";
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
    getConnectionInfo: vi.fn(),
    listTokens: vi.fn(),
    createToken: vi.fn(),
    revokeToken: vi.fn(),
    checkAnswerable: vi.fn(),
    getAuditLogs: vi.fn(),
    getAiStatus: vi.fn(),
    getSettings: vi.fn(),
    getSecuritySettings: vi.fn(),
    listDomains: vi.fn(),
    getAccessPolicy: vi.fn(),
  },
}));

/** 连接信息只用于让 MCP 面板渡过加载态；本文件只验证「可答性预检」卡的三态结果。 */
const CONNECTION_INFO: McpConnectionInfoResponse = {
  token_masked: "chs_••••••••••••1234",
  stdio_config: {
    type: "stdio",
    command: "node",
    args: ["/tmp/fake-vault/apps/server/src/mcp-stdio.ts"],
    env: { CHEESES_MCP_BEARER_TOKEN: "chs_live_secret_token_1234" },
  },
  http_config: {
    type: "streamable_http",
    url: "http://127.0.0.1:3100/mcp",
    headers: { Authorization: "Bearer chs_live_secret_token_1234" },
  },
  authorized_domains_count: 3,
  authorized_concepts_count: 42,
  tools: [...MCP_TOOL_NAMES],
};

const MATCHED_CONCEPT = { id: "c0000001-0000-4000-8000-000000000001", name: "Apache Kafka" };

const COVERED: CheckAnswerableResponse = {
  status: "covered",
  matched_concepts: [MATCHED_CONCEPT],
  missing_terms: [],
  suggestions: [],
};

const PARTIAL: CheckAnswerableResponse = {
  status: "partial",
  matched_concepts: [MATCHED_CONCEPT],
  missing_terms: ["零拷贝"],
  suggestions: ["先确认与「零拷贝」相关的概念已提炼并开放，再重新测试。"],
};

const UNCOVERED: CheckAnswerableResponse = {
  status: "uncovered",
  matched_concepts: [],
  missing_terms: ["量子纠缠"],
  suggestions: ["先在知识域中开放与「量子纠缠」相关的概念，再重新测试。"],
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC settings → MCP 可答性预检 card (v1.0 M10 / ADR-053 / ADR-064 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValue(CONNECTION_INFO);
    // v2.0 M18 命名令牌卡自查询：给最小空夹具让面板正常渡过加载态（本文件不验证该卡）
    vi.mocked(apiClient.listTokens).mockReset();
    vi.mocked(apiClient.listTokens).mockResolvedValue({ tokens: [] });
    vi.mocked(apiClient.checkAnswerable).mockReset();
    vi.mocked(apiClient.checkAnswerable).mockResolvedValue(COVERED);
    vi.mocked(apiClient.getAuditLogs).mockReset();
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue({
      items: [],
      total: 0,
      retention_days: 30,
    });
    // v1.3 开放范围卡自查询：给最小夹具让面板正常渡过加载态（本文件不验证该卡）
    vi.mocked(apiClient.listDomains).mockReset();
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [
        {
          id: "d0000002-0000-4000-8000-000000000002",
          name: "工程笔记",
          color: "violet",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
      ],
      ontology_version: 2,
    });
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 2,
    });
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "local_loopback",
      embedding_egress: "local_loopback",
    });
    vi.mocked(apiClient.getSettings).mockReset();
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      ontology_version: 2,
      ignore_paths: [],
      watcher_enabled: true,
    });
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue({
      pii: {
        enabled_for_cloud: false,
        mode: "redact_and_restore",
        builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: true },
        custom_items: [],
        allowlist: [],
      },
      audit_retention_days: 30,
      mcp_token_masked: "chs_••••••••••••1234",
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("runs the single-line answerability check inside its own card and renders the covered state with matched concepts", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-tokens-card");

    // v3.11 W3：概念命中测试已合并进统一「检索测试」卡的「概念」模式
    const checkCard = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(checkCard).getByText("概念"));
    const input = within(checkCard).getByTestId("mcp-preview-query-input");
    expect(within(checkCard).queryByTestId("mcp-check-idle")).toBeNull();
    expect(
      within(screen.getByTestId("mcp-tokens-card")).queryByTestId("mcp-preview-query-input"),
    ).toBeNull();

    await user.type(input, "Kafka 的顺序写盘是什么？{enter}");
    await waitFor(() =>
      expect(apiClient.checkAnswerable).toHaveBeenCalledWith(
        { question: "Kafka 的顺序写盘是什么？" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );

    const status = await within(checkCard).findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("covered");
    expect(status.textContent).toContain("命中");
    expect(within(checkCard).getByTestId("mcp-check-matched").textContent).toContain(
      "Apache Kafka",
    );
    expect(within(checkCard).queryByTestId("mcp-check-missing")).toBeNull();
    expect(within(checkCard).queryByTestId("mcp-check-suggestions")).toBeNull();
  });

  it("renders the uncovered state with missing terms and suggestions, and the error state with retry", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.checkAnswerable)
      .mockResolvedValueOnce(UNCOVERED)
      .mockRejectedValueOnce(new ApiClientErrorCtor(500, "INTERNAL_ERROR", "预检失败，请重试。"))
      .mockResolvedValueOnce(COVERED);

    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-tokens-card");
    const checkCard = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(checkCard).getByText("概念"));

    const input = within(checkCard).getByTestId("mcp-preview-query-input");
    await user.type(input, "量子纠缠{enter}");
    const status = await within(checkCard).findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("uncovered");
    expect(status.textContent).toContain("未命中");
    expect(within(checkCard).getByText("未命中任何开放概念")).not.toBeNull();
    expect(within(checkCard).getByTestId("mcp-check-missing").textContent).toContain("量子纠缠");
    expect(within(checkCard).getByTestId("mcp-check-suggestions").textContent).toContain(
      "再重新测试",
    );

    // 换一个新问题再次提交触发请求失败：就近「重试」按钮绝不伪装空数据
    await user.type(input, "为什么？{enter}");
    const errorState = await within(checkCard).findByTestId("mcp-check-error");
    expect(errorState.textContent).toContain("预检失败，请重试。");

    await user.click(within(checkCard).getByTestId("mcp-check-error-retry"));
    const recovered = await within(checkCard).findByTestId("mcp-check-status");
    expect(recovered.getAttribute("data-status")).toBe("covered");
  });

  it("renders the partial state with matched concepts, missing terms and suggestions together", async () => {
    vi.mocked(apiClient.checkAnswerable).mockResolvedValueOnce(PARTIAL);
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-tokens-card");
    const checkCard = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(checkCard).getByText("概念"));

    const input = within(checkCard).getByTestId("mcp-preview-query-input");
    await user.type(input, "Kafka 的零拷贝{enter}");
    await waitFor(() =>
      expect(apiClient.checkAnswerable).toHaveBeenCalledWith(
        { question: "Kafka 的零拷贝" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );

    const status = await within(checkCard).findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("partial");
    expect(status.textContent).toContain("部分命中");
    // partial 三段齐渲染：命中概念 + 缺失词 + 补充建议（契约 07 §2.2 三态全量实证）
    expect(within(checkCard).getByTestId("mcp-check-matched").textContent).toContain(
      "Apache Kafka",
    );
    expect(within(checkCard).getByTestId("mcp-check-missing").textContent).toContain("零拷贝");
    expect(within(checkCard).getByTestId("mcp-check-suggestions").textContent).toContain(
      "补充建议",
    );
    expect(within(checkCard).getByTestId("mcp-check-suggestions").textContent).toContain(
      "再重新测试",
    );
  });
});
