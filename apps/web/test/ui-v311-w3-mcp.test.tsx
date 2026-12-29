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

  it("renders compact McpQuickConnectCard and opens modal with Claude Code CLI, generic JSON, and local Stdio tabs without leaking raw bearer tokens", async () => {
    renderWithProviders(<McpQuickConnectCard info={MOCK_INFO} />);
    const openBtn = screen.getByTestId("btn-mcp-quick-connect-open");
    expect(openBtn).toBeTruthy();
    expect(screen.queryByTestId("mcp-quick-connect-modal")).toBeNull();

    fireEvent.click(openBtn);
    await waitFor(() => expect(screen.getByTestId("mcp-quick-connect-modal")).toBeTruthy());

    const cliBlock = screen.getByTestId("mcp-quick-connect-cli");
    expect(cliBlock.textContent).toContain("claude mcp add --transport http cheeses");
    expect(cliBlock.textContent).not.toContain("secret-do-not-render");
    expect(screen.getByTestId("btn-copy-mcp-connect")).toBeTruthy();
    expect(screen.getByTestId("mcp-quick-connect-summary").textContent).toContain(
      "HTTP 与 CLI 复用 127.0.0.1:4321",
    );
    expect(screen.getByTestId("mcp-quick-connect-summary").textContent).toContain(
      "已开放概念 2 个",
    );
    expect(screen.getByTestId("mcp-quick-connect-summary").textContent).toContain(
      "排除目录始终隐藏",
    );

    fireEvent.click(screen.getByRole("radio", { name: "通用 JSON" }));
    const jsonBlock = screen.getByTestId("mcp-quick-connect-json");
    expect(jsonBlock.textContent).toContain('"mcpServers"');
    expect(jsonBlock.textContent).not.toContain("secret-do-not-render");
    expect(screen.getByTestId("btn-download-mcp-json")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "本地 Stdio" }));
    const stdioBlock = screen.getByTestId("mcp-quick-connect-stdio");
    expect(stdioBlock.textContent).toContain("CHEESES_MCP_BEARER_TOKEN");
    expect(stdioBlock.textContent).not.toContain("secret-do-not-render");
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

  it("blocks queries during in-flight revocation PATCH and clears stale covered results even when ontology_version stays unchanged (P1-04)", async () => {
    const { McpPreviewQueryCard } = await import("@/features/settings/McpPreviewQueryCard");
    const { McpScopeCard } = await import("@/features/settings/McpScopeCard");
    const { queryKeys } = await import("@/lib/query-keys");

    let resolvePatch!: (val: unknown) => void;
    vi.spyOn(apiClient, "listDomains").mockResolvedValue({
      domains: [
        {
          id: "dom-1",
          name: "开放域",
          color: "violet",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
      ],
      ontology_version: 1,
    });
    vi.spyOn(apiClient, "getAccessPolicy").mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: ["dom-1"] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 1,
    });
    vi.spyOn(apiClient, "updateAccessPolicy").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePatch = resolve;
        }) as never,
    );

    const checkSpy = vi
      .spyOn(apiClient, "checkAnswerable")
      .mockResolvedValueOnce({
        status: "covered",
        matched_concepts: [{ id: "c-1", name: "Kafka" }],
        missing_terms: [],
        suggestions: [],
      })
      .mockResolvedValueOnce({
        status: "uncovered",
        matched_concepts: [],
        missing_terms: ["Kafka"],
        suggestions: ["请先开放概念域"],
      });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <AntdApp>
          <McpScopeCard info={MOCK_INFO} />
          <McpPreviewQueryCard />
        </AntdApp>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("mcp-domain-checkbox-dom-1")).toBeTruthy());

    // 1. Query succeeds while domain is open
    fireEvent.click(screen.getByRole("radio", { name: "概念" }));
    const input = screen.getByTestId("mcp-preview-query-input");
    fireEvent.change(input, { target: { value: "Kafka" } });
    fireEvent.click(screen.getByTestId("btn-mcp-preview-search"));
    await waitFor(() =>
      expect(screen.getByTestId("mcp-check-status").getAttribute("data-status")).toBe("covered"),
    );

    // 2. Uncheck domain -> PATCH is in-flight: stale result cleared AND search button disabled
    fireEvent.click(screen.getByTestId("mcp-domain-checkbox-dom-1"));
    await waitFor(() => expect(screen.queryByTestId("mcp-check-status")).toBeNull());
    expect((screen.getByTestId("btn-mcp-preview-search") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("btn-mcp-preview-search"));
    expect(checkSpy).toHaveBeenCalledTimes(1);

    // 3. PATCH completes WITHOUT bumping ontology_version (real server behavior: ontology_version stays 1)
    resolvePatch({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      ontology_version: 1,
    });
    await waitFor(() =>
      expect((screen.getByTestId("btn-mcp-preview-search") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(screen.queryByTestId("mcp-check-status")).toBeNull();

    // 4. Subsequent query runs under revoked permission and shows uncovered
    fireEvent.click(screen.getByTestId("btn-mcp-preview-search"));
    await waitFor(() =>
      expect(screen.getByTestId("mcp-check-status").getAttribute("data-status")).toBe("uncovered"),
    );

    // 5. Even if cache data updates with identical ontology_version (dataUpdatedAt advances), results clear
    await new Promise((r) => setTimeout(r, 5));
    qc.setQueryData(queryKeys.accessPolicy, {
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 1,
    });
    await waitFor(() => expect(screen.queryByTestId("mcp-check-status")).toBeNull());
  });
});
