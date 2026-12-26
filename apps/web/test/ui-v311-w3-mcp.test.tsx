// @vitest-environment happy-dom
import { McpAuditLogsCard } from "@/features/settings/McpAuditLogsCard";
import { McpQuickConnectCard } from "@/features/settings/McpQuickConnectCard";
import { apiClient } from "@/lib/api-client";
import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithProviders(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AntdApp>{ui}</AntdApp>
    </QueryClientProvider>,
  );
}

const MOCK_INFO = {
  http_config: {
    type: "streamable_http" as const,
    url: "http://127.0.0.1:4321/mcp",
    headers: { Authorization: "Bearer secret-do-not-render" },
  },
  stdio_config: {
    type: "stdio" as const,
    command: "/usr/local/bin/node",
    args: ["/opt/tsx", "/opt/mcp-stdio.ts"],
    env: { CHEESES_MCP_BEARER_TOKEN: "secret-do-not-render" },
  },
  token_masked: "sec****der",
  authorized_domains_count: 1,
  authorized_concepts_count: 2,
  tools: [],
} as unknown as McpConnectionInfoResponse;

describe("v3.11 W3 McpAuditLogsCard & McpQuickConnectCard", () => {
  it("renders empty, error+retry, and list states for McpAuditLogsCard using existing GET /api/audit/logs", async () => {
    const spy = vi
      .spyOn(apiClient, "getAuditLogs")
      .mockResolvedValueOnce({ items: [], total: 0, retention_days: 30 })
      .mockRejectedValueOnce(new Error("审计接口异常"))
      .mockResolvedValueOnce({
        items: [
          {
            id: 101,
            source: "ai",
            category: "mcp_query",
            operation: "search_passages",
            actor: "AIConsumer",
            provider: "mcp_http",
            status: "ok",
            summary: "token=tok-1；命中 2 条片段",
            duration_ms: 21,
            created_at: "2026-12-26T10:00:00.000Z",
          },
        ],
        total: 1,
        retention_days: 30,
      });

    renderWithProviders(<McpAuditLogsCard />);
    await waitFor(() => expect(screen.getByTestId("mcp-audit-empty")).toBeTruthy());
    expect(spy).toHaveBeenCalledWith({ category: "mcp_query", limit: 50 });

    fireEvent.click(screen.getByTestId("btn-mcp-audit-refresh"));
    await waitFor(() => expect(screen.getByTestId("mcp-audit-error")).toBeTruthy());

    fireEvent.click(screen.getByTestId("mcp-audit-error-retry"));
    await waitFor(() => expect(screen.getByTestId("mcp-audit-list")).toBeTruthy());
    expect(screen.getByTestId("mcp-audit-list").textContent).toContain("片段检索");
    expect(screen.getByTestId("mcp-audit-list").textContent).toContain("tok-1");
  });

  it("renders Claude Code CLI and generic JSON tabs in McpQuickConnectCard without leaking raw bearer tokens", () => {
    renderWithProviders(<McpQuickConnectCard info={MOCK_INFO} />);
    const cliBlock = screen.getByTestId("mcp-quick-connect-cli");
    expect(cliBlock.textContent).toContain("claude mcp add --transport http cheeses");
    expect(cliBlock.textContent).not.toContain("secret-do-not-render");

    fireEvent.click(screen.getByRole("radio", { name: "通用 JSON" }));
    const jsonBlock = screen.getByTestId("mcp-quick-connect-json");
    expect(jsonBlock.textContent).toContain('"mcpServers"');
    expect(jsonBlock.textContent).not.toContain("secret-do-not-render");
    expect(screen.getByTestId("btn-download-mcp-json")).toBeTruthy();
  });
});
