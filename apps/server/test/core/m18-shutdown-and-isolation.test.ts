import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  API_PATHS,
  DiscoveryRunResponseSchema,
  ERROR_REGISTRY,
  ErrorCodeSchema,
  McpTokenCreateRequestSchema,
  McpTokenCreatedResponseSchema,
  McpTokenInfoSchema,
  McpTokenListResponseSchema,
  McpTokenRevokeResponseSchema,
} from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  deriveMcpTrustedHosts,
  deriveMcpTrustedOrigins,
  isTrustedMcpHost,
  isTrustedMcpOrigin,
  loadServerConfig,
} from "../../src/boot/config.js";
import { type GracefulShutdownDeps, performGracefulShutdown } from "../../src/boot/shutdown.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";

/**
 * M18 Wave 1 契约底座测试（ADR-093 / ADR-094 / v2.0.md §一.4）：
 * - 优雅停机时序（假依赖事件序 + 真实端口/真实 collab 集成）；
 * - `/mcp` 受信 Host/Origin fail-closed 生效集合派生；
 * - M18 shared 契约面自检（incomplete_batches / AI_OUTPUT_TRUNCATED / 多命名令牌 API）。
 * 全部夹具跑 `os.tmpdir()`，绝不触碰真实笔记库与常驻实例。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitForEvents(
  events: string[],
  expected: string[],
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (expected.every((name) => events.includes(name))) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等待停机事件超时：期望 [${expected.join(", ")}]，实际 [${events.join(" → ")}]`);
}

describe("优雅停机时序（ADR-094③，注入假依赖可观测）", () => {
  it("drains in-flight work first, then closes watcher, then collab, then exits 0", async () => {
    const events: string[] = [];
    const closed: string[] = [];
    const exitCodes: number[] = [];
    const deps: GracefulShutdownDeps = {
      server: { close: (onClosed) => onClosed?.() },
      watcher: {
        close: () => {
          closed.push("watcher");
        },
      },
      collab: {
        close: () => {
          closed.push("collab");
        },
      },
      log: () => {},
      exit: (code) => {
        exitCodes.push(code);
      },
      events,
    };
    performGracefulShutdown(deps);
    await waitForEvents(events, ["exit:0"]);
    expect(events).toEqual([
      "shutdown:start",
      "server.closing",
      "drained",
      "watcher.closed",
      "collab.closed",
      "exit:0",
    ]);
    // 排空必须发生在关库之前（collab 先关会让在途写撞断库）
    expect(closed).toEqual(["watcher", "collab"]);
    expect(exitCodes).toEqual([0]);
  });

  it("force-exits with code 1 (skipping watcher/collab close) when draining times out", async () => {
    const events: string[] = [];
    const closed: string[] = [];
    const exitCodes: number[] = [];
    performGracefulShutdown({
      // 排空永不完成的假 server
      server: { close: () => {} },
      watcher: {
        close: () => {
          closed.push("watcher");
        },
      },
      collab: {
        close: () => {
          closed.push("collab");
        },
      },
      drainTimeoutMs: 30,
      log: () => {},
      exit: (code) => {
        exitCodes.push(code);
      },
      events,
    });
    await waitForEvents(events, ["exit:1"]);
    expect(events).toContain("drain-timeout");
    expect(closed).toEqual([]);
    expect(exitCodes).toEqual([1]);
  });

  it("ignores repeated shutdown signals (idempotent)", async () => {
    const events: string[] = [];
    const exitCodes: number[] = [];
    const deps: GracefulShutdownDeps = {
      server: { close: (onClosed) => onClosed?.() },
      watcher: { close: () => {} },
      collab: { close: () => {} },
      log: () => {},
      exit: (code) => {
        exitCodes.push(code);
      },
      events,
    };
    performGracefulShutdown(deps);
    performGracefulShutdown(deps);
    performGracefulShutdown(deps);
    await waitForEvents(events, ["exit:0"]);
    expect(exitCodes).toEqual([0]);
    expect(events.filter((name) => name === "shutdown:start")).toHaveLength(1);
  });

  it("ignores repeated shutdown signals even without events array (production path)", async () => {
    let closeCalls = 0;
    const exitCodes: number[] = [];
    const server = {
      close: (onClosed?: () => void) => {
        closeCalls += 1;
        setTimeout(() => onClosed?.(), 10);
      },
    };
    const deps: GracefulShutdownDeps = {
      server,
      watcher: { close: () => {} },
      collab: { close: () => {} },
      log: () => {},
      exit: (code) => {
        exitCodes.push(code);
      },
    };
    performGracefulShutdown(deps);
    performGracefulShutdown(deps);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(closeCalls).toBe(1);
    expect(exitCodes).toEqual([0]);
  });
});

describe("优雅停机集成（真实临时 vault + 隔离端口 0 + 真实 collab）", () => {
  it("completes the in-flight request during shutdown, refuses new connections, and closes collab after drain", async () => {
    const vault = createTempVault("cheeses-m18-shutdown-");
    tmpDirs.push(vault.dir);
    const collab = CollabSqliteEngine.open(vault.realDir);
    let collabClosed = false;
    let entered = false;
    let releaseSlow!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const testApp = new Hono().get("/slow", async (c) => {
      entered = true;
      await gate;
      return c.json({ ok: true });
    });
    const server = serve({ fetch: testApp.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const port = (server.address() as AddressInfo).port;

    // 注意：不 await 响应头（gated handler 不回包），仅发出请求并等处理段进入
    let responseHandler: ((res: http.IncomingMessage) => void) | null = null;
    const responseDone = new Promise<{ status: number; body: string }>((resolve, reject) => {
      responseHandler = (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk as Buffer));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      };
    });
    const inFlightReq = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/slow",
        method: "GET",
        agent: new http.Agent({ keepAlive: false }),
      },
      (res) => {
        responseHandler?.(res);
      },
    );
    inFlightReq.on("error", () => {});
    inFlightReq.end();
    const deadline = Date.now() + 2000;
    while (!entered && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(entered, "在途请求应已进入处理段").toBe(true);

    const events: string[] = [];
    let exitCode = -1;
    performGracefulShutdown({
      server,
      watcher: { close: () => {} },
      collab: {
        close: () => {
          collabClosed = true;
          collab.close();
        },
      },
      drainTimeoutMs: 5000,
      log: () => {},
      exit: (code) => {
        exitCode = code;
      },
      events,
    });

    // 排空窗口内服务端不得提前判 Drain 完成（连接仍挂着），在途请求保持悬挂
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(events).not.toContain("drained");

    releaseSlow();
    // 在途请求在停机窗口内完整完成
    const inFlight = await responseDone;
    expect(inFlight.status).toBe(200);
    expect(JSON.parse(inFlight.body)).toEqual({ ok: true });

    await waitForEvents(events, ["exit:0"]);
    expect(exitCode).toBe(0);
    // collab 关闭严格发生在排空（drained）之后
    expect(events).toEqual([
      "shutdown:start",
      "server.closing",
      "drained",
      "watcher.closed",
      "collab.closed",
      "exit:0",
    ]);
    expect(collabClosed).toBe(true);

    // 停机后新连接被拒（服务端已停止监听）
    await expect(
      new Promise<http.IncomingMessage>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, path: "/slow", method: "GET" },
          resolve,
        );
        req.on("error", reject);
        req.end();
      }),
    ).rejects.toThrow();
  });
});

describe("/mcp 受信 Host/Origin 生效集合（fail-closed，ADR-094）", () => {
  it("defaults to loopback-only when no trusted hosts/origins are configured", () => {
    const vault = createTempVault("cheeses-m18-config-");
    tmpDirs.push(vault.dir);
    const config = loadServerConfig({ CHEESES_LIBRARY_DIR: vault.realDir });
    expect([...config.mcpTrustedHosts].sort()).toEqual(["127.0.0.1", "localhost", "::1"].sort());
    expect(config.mcpTrustedOrigins).toEqual([
      "http://127.0.0.1",
      "http://localhost",
      "http://[::1]",
    ]);
    expect(isTrustedMcpHost("evil.example.com", config.mcpTrustedHosts)).toBe(false);
    expect(isTrustedMcpOrigin("https://evil.example.com", config.mcpTrustedOrigins)).toBe(false);
    // 回环任意端口放行（保持既有 /mcp 回环语义）
    expect(isTrustedMcpHost("127.0.0.1:3100", config.mcpTrustedHosts)).toBe(true);
    expect(isTrustedMcpOrigin("http://localhost:9876", config.mcpTrustedOrigins)).toBe(true);
  });

  it("unions explicit trusted entries over the loopback defaults with port-strict matching", () => {
    const hosts = deriveMcpTrustedHosts(["mcp.example.com", "10.0.0.5:3100", "[::1]:4200"]);
    expect(hosts).toContain("mcp.example.com");
    expect(hosts).toContain("127.0.0.1");
    expect(isTrustedMcpHost("mcp.example.com:9999", hosts)).toBe(true);
    expect(isTrustedMcpHost("10.0.0.5:3100", hosts)).toBe(true);
    expect(isTrustedMcpHost("10.0.0.5:9999", hosts)).toBe(false);
    expect(isTrustedMcpHost("[::1]:4200", hosts)).toBe(true);
    expect(isTrustedMcpHost("attacker.example.com", hosts)).toBe(false);

    const origins = deriveMcpTrustedOrigins(["https://team.example.com"]);
    expect(isTrustedMcpOrigin("https://team.example.com", origins)).toBe(true);
    expect(isTrustedMcpOrigin("https://team.example.com:8443", origins)).toBe(false);
    expect(isTrustedMcpOrigin("http://team.example.com", origins)).toBe(false);
    expect(isTrustedMcpOrigin("https://evil.example.com", origins)).toBe(false);
    expect(isTrustedMcpOrigin("not-a-url", origins)).toBe(false);
  });
});

describe("M18 shared 契约面自检（Wave 2 消费面）", () => {
  it("registers AI_OUTPUT_TRUNCATED as 502 in the error registry", () => {
    expect(ErrorCodeSchema.options).toContain("AI_OUTPUT_TRUNCATED");
    expect(ERROR_REGISTRY.AI_OUTPUT_TRUNCATED.status).toBe(502);
    expect(ERROR_REGISTRY.AI_OUTPUT_TRUNCATED.userMessage.length).toBeGreaterThan(0);
  });

  it("adds optional non-negative incomplete_batches to DiscoveryRunResponse", () => {
    const base = {
      run_id: "run-1",
      status: "completed",
      processed_docs: 1,
      pending_concepts_added: 0,
      clusters_added: 0,
      pending_relations_added: 0,
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
    };
    // 缺省语义为 0（既有响应构造方零破坏）
    expect(DiscoveryRunResponseSchema.parse({ ...base }).incomplete_batches).toBeUndefined();
    expect(
      DiscoveryRunResponseSchema.parse({ ...base, incomplete_batches: 2 }).incomplete_batches,
    ).toBe(2);
    expect(DiscoveryRunResponseSchema.safeParse({ ...base, incomplete_batches: -1 }).success).toBe(
      false,
    );
  });

  it("locks the multi-named MCP token API contract schemas", () => {
    expect(API_PATHS.MCP_TOKENS).toBe("/api/mcp/tokens");
    expect(API_PATHS.MCP_TOKEN_BY_ID).toBe("/api/mcp/tokens/:id");

    const info = McpTokenInfoSchema.parse({
      token_id: "t-1",
      name: "只读客户端 A",
      scoped_domain_ids: ["d-1"],
      status: "active",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    expect(info.status).toBe("active");
    expect(McpTokenListResponseSchema.parse({ tokens: [info] }).tokens).toHaveLength(1);
    const created = McpTokenCreatedResponseSchema.parse({
      token: "bearer-plaintext",
      info,
      stdio_config: { type: "stdio", command: "node", args: ["mcp-stdio.js"], env: {} },
      http_config: { type: "streamable_http", url: "http://127.0.0.1:3100/mcp", headers: {} },
    });
    expect(created.token).toBe("bearer-plaintext");
    expect(McpTokenRevokeResponseSchema.parse({ revoked: true }).revoked).toBe(true);
    // 域子集至少 1 项；元数据 Schema 严禁出现哈希/明文令牌面
    expect(
      McpTokenCreateRequestSchema.safeParse({ name: "x", scoped_domain_ids: [] }).success,
    ).toBe(false);
    expect("token_hash" in McpTokenInfoSchema.shape).toBe(false);
    expect("token" in McpTokenInfoSchema.shape).toBe(false);
  });
});
