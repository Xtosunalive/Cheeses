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

  it("aborts in-flight concept check and ignores late covered response after domain revocation (P1-04)", async () => {
    const { McpPreviewQueryCard } = await import("@/features/settings/McpPreviewQueryCard");
    const { queryKeys } = await import("@/lib/query-keys");

    let resolveFirst!: (val: unknown) => void;
    const signals: AbortSignal[] = [];

    vi.spyOn(apiClient, "getAccessPolicy").mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: ["dom-1"] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 1,
    });

    const checkSpy = vi
      .spyOn(apiClient, "checkAnswerable")
      .mockImplementationOnce((_payload, opts) => {
        if (opts?.signal) signals.push(opts.signal);
        return new Promise((resolve) => {
          resolveFirst = resolve;
        }) as never;
      })
      .mockImplementationOnce((_payload, opts) => {
        if (opts?.signal) signals.push(opts.signal);
        return Promise.resolve({
          status: "uncovered",
          matched_concepts: [],
          missing_terms: ["Kafka"],
          suggestions: ["请先开放概念域"],
        });
      });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <AntdApp>
          <McpPreviewQueryCard />
        </AntdApp>
      </QueryClientProvider>,
    );

    // Wait for initial accessPolicy load
    await waitFor(() => expect(qc.getQueryData(queryKeys.accessPolicy)).toBeTruthy());

    // Switch to concept mode & submit "Kafka" (in-flight delayed response)
    fireEvent.click(screen.getByRole("radio", { name: "概念" }));
    const input = screen.getByTestId("mcp-preview-query-input");
    fireEvent.change(input, { target: { value: "Kafka" } });
    fireEvent.click(screen.getByTestId("btn-mcp-preview-search"));
    await waitFor(() => expect(checkSpy).toHaveBeenCalledTimes(1));

    // Revoke allowed_domain_ids -> must abort first request and clear state
    qc.setQueryData(queryKeys.accessPolicy, {
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 2,
    });
    await waitFor(() => expect(signals[0]?.aborted).toBe(true));

    // Re-submit same question "Kafka" under revoked scope -> must issue second request
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", charCode: 13 });
    await waitFor(() => expect(checkSpy).toHaveBeenCalledTimes(2));

    // Release stale first response late -> must NEVER overwrite uncovered with covered
    resolveFirst({
      status: "covered",
      matched_concepts: [{ id: "c-1", name: "Kafka" }],
      missing_terms: [],
      suggestions: [],
    });

    await waitFor(() =>
      expect(screen.getByTestId("mcp-check-status").getAttribute("data-status")).toBe("uncovered"),
    );
  });

  it("clears stale covered results fetched during in-flight revocation PATCH once PATCH commits (P1-04)", async () => {
    const { McpPreviewQueryCard } = await import("@/features/settings/McpPreviewQueryCard");
    const { queryKeys } = await import("@/lib/query-keys");

    vi.spyOn(apiClient, "getAccessPolicy").mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: ["dom-1"] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 1,
    });

    vi.spyOn(apiClient, "checkAnswerable").mockResolvedValueOnce({
      status: "covered",
      matched_concepts: [{ id: "c-1", name: "Kafka" }],
      missing_terms: [],
      suggestions: [],
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <AntdApp>
          <McpPreviewQueryCard />
        </AntdApp>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(queryKeys.accessPolicy)).toBeTruthy());

    // 1. Optimistic revocation (onMutate): allowed_domain_ids becomes [], ontology_version still 1
    qc.setQueryData(queryKeys.accessPolicy, {
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 1,
    });

    // 2. While PATCH is still in-flight, user submits concept check and server responds with old covered state
    fireEvent.click(screen.getByRole("radio", { name: "概念" }));
    const input = screen.getByTestId("mcp-preview-query-input");
    fireEvent.change(input, { target: { value: "Kafka" } });
    fireEvent.click(screen.getByTestId("btn-mcp-preview-search"));
    await waitFor(() =>
      expect(screen.getByTestId("mcp-check-status").getAttribute("data-status")).toBe("covered"),
    );

    // 3. PATCH completes (onSuccess): ontology_version increments to 2 -> stale covered result MUST be cleared
    qc.setQueryData(queryKeys.accessPolicy, {
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 2,
    });

    await waitFor(() => expect(screen.queryByTestId("mcp-check-status")).toBeNull());
  });
});
