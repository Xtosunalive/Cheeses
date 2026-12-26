import { spawnSync } from "node:child_process";
import { buildQuickConnectPayloads } from "@/features/settings/McpQuickConnectCard";
import { parseMcpAuditRow } from "@/features/settings/mcp-audit-parse-pure";
import type { AuditLogItem, McpConnectionInfoResponse } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("v3.11 W3 mcp-audit-parse-pure & buildQuickConnectPayloads", () => {
  it("parses token attribution, status, operation label and duration without leaking raw tokens", () => {
    const okRow: AuditLogItem = {
      id: 1,
      source: "ai",
      category: "mcp_query",
      operation: "search_concepts",
      actor: "AIConsumer",
      provider: "mcp_http",
      status: "ok",
      summary: "token=tok-claude-1；命中 3 个概念",
      duration_ms: 14.6,
      created_at: "2026-12-26T10:00:00.000Z",
    };
    const parsedOk = parseMcpAuditRow(okRow);
    expect(parsedOk.operationLabel).toBe("概念检索");
    expect(parsedOk.tokenLabel).toBe("tok-claude-1");
    expect(parsedOk.status).toBe("ok");
    expect(parsedOk.statusLabel).toBe("成功");
    expect(parsedOk.summaryText).toBe("命中 3 个概念");
    expect(parsedOk.durationLabel).toBe("15 ms");

    const blockedRow: AuditLogItem = {
      id: 2,
      source: "ai",
      category: "mcp_query",
      operation: "http_gate_auth",
      actor: "AIConsumer",
      provider: "mcp_http",
      status: "blocked",
      summary: "令牌无效或已吊销",
      duration_ms: undefined as unknown as number,
      created_at: "2026-12-26T10:01:00.000Z",
    };
    const parsedBlocked = parseMcpAuditRow(blockedRow);
    expect(parsedBlocked.operationLabel).toBe("令牌拦截");
    expect(parsedBlocked.tokenLabel).toBe("未归因");
    expect(parsedBlocked.status).toBe("blocked");
    expect(parsedBlocked.statusLabel).toBe("已拦截");
    expect(parsedBlocked.durationLabel).toBe("—");
  });

  it("builds readonly CLI, .mcp.json and stdio commands using token placeholder (never raw bearer token)", () => {
    const info = {
      http_config: {
        type: "streamable_http" as const,
        url: "http://127.0.0.1:4321/mcp",
        headers: { Authorization: "Bearer super-secret-legacy-token-12345" },
      },
      stdio_config: {
        type: "stdio" as const,
        command: "/usr/local/bin/node",
        args: ["/opt/cheeses/tsx", "/opt/cheeses/mcp-stdio.ts"],
        env: { CHEESES_MCP_BEARER_TOKEN: "super-secret-legacy-token-12345" },
      },
      token_masked: "sup****345",
      authorized_domains_count: 1,
      authorized_concepts_count: 2,
      tools: [],
    } as unknown as McpConnectionInfoResponse;

    const payloads = buildQuickConnectPayloads(info);
    expect(payloads.cliCommand).toContain("claude mcp add --transport http cheeses");
    expect(payloads.cliCommand).toContain("http://127.0.0.1:4321/mcp");
    expect(payloads.cliCommand).toContain("<YOUR_MCP_TOKEN>");
    expect(payloads.cliCommand).not.toContain("super-secret-legacy-token-12345");

    const parsedJson = JSON.parse(payloads.mcpJsonText) as {
      mcpServers: { cheeses: { url: string; headers: { Authorization: string } } };
    };
    expect(parsedJson.mcpServers.cheeses.url).toBe("http://127.0.0.1:4321/mcp");
    expect(parsedJson.mcpServers.cheeses.headers.Authorization).toBe("Bearer <YOUR_MCP_TOKEN>");
    expect(payloads.mcpJsonText).not.toContain("super-secret-legacy-token-12345");
    expect(payloads.stdioCommand).toContain("CHEESES_LIBRARY_DIR=");
    expect(payloads.stdioCommand).toContain("CHEESES_MCP_BEARER_TOKEN='<YOUR_MCP_TOKEN>'");
    expect(payloads.stdioCommand).not.toContain("super-secret-legacy-token-12345");

    // P2-03: Parentheses & spaces in library paths must be POSIX-single-quoted and pass /bin/sh -n on Unix
    const cases: ReadonlyArray<{ readonly dir: string; readonly expectedQuoted: string }> = [
      { dir: "/tmp/plain-vault", expectedQuoted: "/tmp/plain-vault" },
      { dir: "/tmp/My Notes Vault", expectedQuoted: "'/tmp/My Notes Vault'" },
      { dir: "/tmp/Notes(2026)/Sub (1)", expectedQuoted: "'/tmp/Notes(2026)/Sub (1)'" },
    ];
    for (const { dir, expectedQuoted } of cases) {
      const p = buildQuickConnectPayloads({
        ...info,
        stdio_config: {
          ...info.stdio_config,
          env: {
            CHEESES_LIBRARY_DIR: dir,
            CHEESES_MCP_BEARER_TOKEN: "super-secret-legacy-token-12345",
          },
        },
      } as unknown as McpConnectionInfoResponse);
      expect(p.stdioCommand).toContain(`CHEESES_LIBRARY_DIR=${expectedQuoted}`);
      expect(p.stdioCommand).not.toContain("super-secret-legacy-token-12345");
      if (process.platform !== "win32") {
        const shCheck = spawnSync("/bin/sh", ["-n", "-c", p.stdioCommand], { encoding: "utf8" });
        expect(shCheck.status).toBe(0);
      }
    }
  });
});
