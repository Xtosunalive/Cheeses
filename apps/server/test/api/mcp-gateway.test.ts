import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheckAnswerableResponseSchema,
  type McpConnectionInfoResponse,
  McpConnectionInfoResponseSchema,
} from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { createMcpToken } from "../../src/core/collab-sqlite-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * M10 MCP HTTP 契约测试（契约 07 §2.2/§2.3 / AC-R10-01 / EC-15 / 剧本 13②③）：
 * - 数据门 `/mcp` 网关门：非法 Origin/Host 403、缺失/错误 Bearer 401 严拒不降级、
 *   全部拦截落 blocked 审计（无端口 app.request() 直测中间件语义）；
 * - 管理端点：LocalOwner 正常 + 严格契约（复制即可用配置内嵌真实令牌）；持有效
 *   Bearer 的 AI 消费端一律 403（只读无管理权）、无效 Bearer 401；rotate 后旧令牌
 *   立即 401；
 * - 合法令牌全链路：真实监听隔离 ephemeral 端口，经 @hono/node-server 原始 req/res
 *   交给 SDK Streamable HTTP transport（无状态模式）完成 initialize → tools/list
 *   → tools/call 的 JSON-RPC 往返。
 */

const openServers: Array<{
  closeAllConnections?: () => void;
  close: (callback?: () => void) => void;
}> = [];
const openStores: Array<() => void> = [];

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const close of openStores.splice(0)) {
    close();
  }
});

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function requestWithHeaders(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  headers?: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.headers = { ...init.headers, "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
}

interface GatewayHarness {
  app: ReturnType<typeof createApp>["app"];
  token: () => string;
  services: ReturnType<typeof createApp>["services"];
  auditOperations: () => Array<{
    operation: string;
    status: string;
    provider: string;
    actor: string;
  }>;
  close: () => void;
}

function setupGatewayHarness(prefix: string): GatewayHarness {
  const vault = createTempVault(prefix);
  writeVaultFile(vault.realDir, "notes/note-a.md", "第一行\n网关笔记正文第二行\n");
  const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  return {
    app,
    token: () => services.localSecurity.getSecurityFile().mcp_bearer_token,
    services,
    auditOperations: () =>
      services.store
        .listRecentAuditLogs(100)
        .filter((log) => log.category === "mcp_query")
        .map((log) => ({
          operation: log.operation,
          status: log.status,
          provider: log.provider,
          actor: log.actor,
        })),
    close: () => {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    },
  };
}

describe("POST /mcp 数据门网关门（AC-R10-01 / EC-15 / 剧本 13②）", () => {
  it("非法 Origin 与非法 Host（DNS 重绑定形态）一律 403 且落 blocked 审计", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-gw-origin-");
    const token = harness.token();
    const evilOrigin = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Origin: "https://evil.example.com",
      Host: "127.0.0.1",
      authorization: `Bearer ${token}`,
    });
    expect(evilOrigin.status).toBe(403);
    expect((evilOrigin.json as { error: { code: string } }).error.code).toBe("PATH_FORBIDDEN");

    const rebindingHost = await requestWithHeaders(
      harness.app,
      "POST",
      API_PATHS.MCP_HTTP_ENDPOINT,
      {
        Host: "attacker.example.com",
        authorization: `Bearer ${token}`,
      },
    );
    expect(rebindingHost.status).toBe(403);

    const missingHost = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      authorization: `Bearer ${token}`,
    });
    expect(missingHost.status).toBe(403);

    const blocked = harness.auditOperations().filter((log) => log.operation === "http_gate_origin");
    expect(blocked.length).toBe(3);
    expect(blocked.every((log) => log.status === "blocked" && log.provider === "mcp_http")).toBe(
      true,
    );
    harness.close();
  });

  it("缺失/错误 Bearer 令牌一律 401 MCP_UNAUTHORIZED 严拒不降级（合法 Origin/Host）", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-gw-auth-");
    const cases: Array<Record<string, string>> = [
      { Host: "127.0.0.1" },
      { Host: "localhost", authorization: `Bearer ${"0".repeat(64)}` },
      { Host: "localhost", authorization: "Basic dXNlcjpwYXNz" },
      { Host: "localhost", authorization: "Bearer " },
    ];
    for (const headers of cases) {
      const res = await requestWithHeaders(
        harness.app,
        "POST",
        API_PATHS.MCP_HTTP_ENDPOINT,
        headers,
      );
      expect(res.status).toBe(401);
      expect((res.json as { error: { code: string } }).error.code).toBe("MCP_UNAUTHORIZED");
    }
    const blocked = harness.auditOperations().filter((log) => log.operation === "http_gate_auth");
    expect(blocked.length).toBe(cases.length);
    expect(blocked.every((log) => log.status === "blocked" && log.actor === "AIConsumer")).toBe(
      true,
    );
    harness.close();
  });
});

describe("MCP 管理端点（仅 LocalOwner，契约 07 §2.2 / AC-R10-01）", () => {
  it("GET connection-info：LocalOwner 正常 + 严格契约 + 复制即可用配置内嵌真实令牌 + 7 工具清单", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-info-");
    const res = await requestWithHeaders(harness.app, "GET", API_PATHS.MCP_CONNECTION_INFO);
    expect(res.status).toBe(200);
    const info = McpConnectionInfoResponseSchema.parse(res.json) as McpConnectionInfoResponse;
    const token = harness.token();
    expect(info.token_masked).toMatch(/^[0-9a-f]{4}•{12}[0-9a-f]{4}$/);
    expect(info.stdio_config.type).toBe("stdio");
    expect(info.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(token);
    expect(info.stdio_config.env.CHEESES_LIBRARY_DIR!.length).toBeGreaterThan(0);
    expect(info.stdio_config.args[1]?.endsWith("mcp-stdio.ts")).toBe(true);
    expect(info.http_config.type).toBe("streamable_http");
    expect(info.http_config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(info.http_config.headers.Authorization).toBe(`Bearer ${token}`);
    expect(info.authorized_domains_count).toBeGreaterThanOrEqual(0);
    expect(info.authorized_concepts_count).toBe(0);
    expect(info.tools).toHaveLength(9);
    expect([...info.tools].sort()).toEqual(
      [
        "check_readiness",
        "check_answerable",
        "search_concepts",
        "get_concept",
        "get_concept_relations",
        "get_concept_evidence",
        "get_source_excerpt",
        "search_passages",
        "get_passage_context",
      ].sort(),
    );
    harness.close();
  });

  it("三端点身份闸：持有效 Bearer（AI 消费端）一律 403；无效 Bearer 401；LocalOwner 正常", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-admin-");
    const token = harness.token();
    const managed: Array<[string, string, unknown]> = [
      ["GET", API_PATHS.MCP_CONNECTION_INFO, undefined],
      ["POST", API_PATHS.MCP_TOKEN_ROTATE, undefined],
      ["POST", API_PATHS.MCP_CHECK_ANSWERABLE, { question: "开放概念" }],
    ];
    for (const [method, urlPath, body] of managed) {
      const asAi = await requestWithHeaders(
        harness.app,
        method,
        urlPath,
        {
          authorization: `Bearer ${token}`,
        },
        body,
      );
      expect(asAi.status).toBe(403);
      expect((asAi.json as { error: { code: string } }).error.code).toBe("ROLE_FORBIDDEN");

      const asInvalid = await requestWithHeaders(
        harness.app,
        method,
        urlPath,
        {
          authorization: "Bearer deadbeef",
        },
        body,
      );
      expect(asInvalid.status).toBe(401);
    }
    // LocalOwner（无 Authorization 头，环回 Web 工作台语义）全部放行
    const ownerInfo = await requestWithHeaders(harness.app, "GET", API_PATHS.MCP_CONNECTION_INFO);
    expect(ownerInfo.status).toBe(200);
    const ownerAnswerable = await requestWithHeaders(
      harness.app,
      "POST",
      API_PATHS.MCP_CHECK_ANSWERABLE,
      undefined,
      {
        question: "网关笔记",
      },
    );
    expect(ownerAnswerable.status).toBe(200);
    const answerable = CheckAnswerableResponseSchema.parse(ownerAnswerable.json);
    expect(typeof answerable.status).toBe("string");
    // 试测框调用落 LocalOwner 审计（provider=mcp_http，与 MCP 工具共用同一函数）
    const answerableLog = harness
      .auditOperations()
      .find((log) => log.operation === "check_answerable");
    expect(answerableLog?.actor).toBe("LocalOwner");
    expect(answerableLog?.status).toBe("ok");
    harness.close();
  });

  it("POST token/rotate：返回同构连接信息且内嵌新令牌；M18 网关恒只认多令牌表（legacy 令牌 401、命名令牌不受 rotate 影响）", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-rotate-");
    const oldToken = harness.token();
    // M18：先签发一个命名令牌（HTTP 网关唯一认此形态）
    const issued = createMcpToken(harness.services.collab, {
      name: "网关链路令牌",
      scopedDomainIds: [],
      createdByUserId: "local-owner",
    });
    const res = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_TOKEN_ROTATE);
    expect(res.status).toBe(200);
    const rotated = McpConnectionInfoResponseSchema.parse(res.json) as McpConnectionInfoResponse;
    const newToken = harness.token();
    expect(newToken).not.toBe(oldToken);
    expect(rotated.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(newToken);
    expect(rotated.http_config.headers.Authorization).toBe(`Bearer ${newToken}`);

    // M18（R19）：HTTP 服务化网关不回落旧本机令牌——rotate 后的新 legacy 令牌对 /mcp 仍 401
    const staleNewLegacy = await requestWithHeaders(
      harness.app,
      "POST",
      API_PATHS.MCP_HTTP_ENDPOINT,
      {
        Host: "127.0.0.1",
        authorization: `Bearer ${newToken}`,
      },
    );
    expect(staleNewLegacy.status).toBe(401);
    // 命名令牌通过网关门（放行进入 transport 层；且 rotate 本机令牌不影响命名令牌）
    const fresh = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1",
      authorization: `Bearer ${issued.token}`,
    });
    expect(fresh.status).not.toBe(401);
    expect(fresh.status).not.toBe(403);
    harness.close();
  });

  it("P1-1/P1-2 回归：管理端点拦截非法 Origin/Host（防跨站 CSRF 重置令牌），非法端口拒绝且引导为「MCP」", async () => {
    const harness = setupGatewayHarness("cheeses-mcp-csrf-");
    const tokenBefore = harness.token();
    const csrfRotate = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_TOKEN_ROTATE, {
      Origin: "https://evil.example",
    });
    expect(csrfRotate.status).toBe(403);
    expect(ApiErrorEnvelopeSchema.parse(csrfRotate.json).error.code).toBe("PATH_FORBIDDEN");
    expect(harness.token()).toBe(tokenBefore);

    const badPortHost = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1:evil",
      authorization: `Bearer ${tokenBefore}`,
    });
    expect(badPortHost.status).toBe(403);

    const unauth = await requestWithHeaders(harness.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1",
    });
    expect(unauth.status).toBe(401);
    const remediation = ApiErrorEnvelopeSchema.parse(unauth.json).error.remediation ?? "";
    expect(remediation).toContain("「MCP」");
    expect(remediation).not.toContain("模型与 MCP");
    harness.close();
  });
});

describe("合法令牌 Streamable HTTP 全链路（真实监听隔离 ephemeral 端口）", () => {
  it("网关门放行 → SDK transport（无状态）→ initialize/tools/list/tools/call JSON-RPC 往返", async () => {
    const vault = createTempVault("cheeses-mcp-http-e2e-");
    writeVaultFile(vault.realDir, "notes/note-a.md", "第一行\n链路笔记正文第二行\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(() => {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    });
    const token = services.localSecurity.getSecurityFile().mcp_bearer_token;
    const nodeServer = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    openServers.push(nodeServer as unknown as { close: () => void });
    await new Promise<void>((resolve) => {
      if (nodeServer.listening) {
        resolve();
        return;
      }
      nodeServer.once("listening", () => resolve());
    });
    const port = (nodeServer.address() as AddressInfo).port;
    // M18（R19）：HTTP 网关唯一认多令牌表——全链路改用命名令牌（legacy 本机令牌恒 401）
    const issued = createMcpToken(services.collab, {
      name: "全链路令牌",
      scopedDomainIds: [],
      createdByUserId: "local-owner",
    });
    const namedToken = issued.token;

    const rpc = async (payload: Record<string, unknown>, useToken = namedToken) => {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${useToken}`,
          origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify(payload),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1) initialize（无状态模式：无会话 id，单请求自足）
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "vitest-mcp-http", version: "0.0.0" },
      },
    });
    expect(init.status).toBe(200);
    const serverInfo = (init.json.result as { serverInfo?: { name?: string } })?.serverInfo;
    expect(serverInfo?.name).toBe("cheeses-mcp");
    // M18/M22（R10 / R19）：服务级 instructions 随 initialize 下发，写明 v3.0 三路召回口径（作废旧纯子串提示）
    const instructions = (init.json.result as { instructions?: string }).instructions ?? "";
    expect(instructions).toContain("三路确定性融合排序");
    expect(instructions).not.toContain("纯子串");
    expect(instructions).toContain("check_answerable");
    expect(instructions).toContain("covered 仅表示");
    expect(instructions).toContain("NOT_FOUND");

    // 2) tools/list：严格 9 只读工具；工具 description 携带 v3.0 三路确定性排序语义
    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list.status).toBe(200);
    const tools =
      (list.json.result as { tools: Array<{ name: string; description?: string }> }).tools ?? [];
    const toolNames = tools.map((tool) => tool.name);
    expect(toolNames).toHaveLength(9);
    expect(JSON.stringify(toolNames)).not.toContain("ask_question");
    const searchTool = tools.find((tool) => tool.name === "search_concepts");
    expect(searchTool?.description).toContain("三路确定性排序");
    expect(searchTool?.description).not.toContain("纯子串");
    const answerableTool = tools.find((tool) => tool.name === "check_answerable");
    expect(answerableTool?.description).toContain("预检");

    // 3) tools/call check_readiness
    const readiness = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "check_readiness", arguments: {} },
    });
    expect(readiness.status).toBe(200);
    const structured = (readiness.json.result as { structuredContent?: { ready?: boolean } })
      .structuredContent;
    expect(structured?.ready).toBe(true);

    // 4) 非法 Origin 同样 403（真实监听形态复验）
    const evil = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        origin: "https://evil.example.com",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
    });
    expect(evil.status).toBe(403);

    // 5) M18：HTTP 网关恒只认多令牌表——rotate 本机令牌后命名令牌不受影响，legacy 令牌恒 401
    const rotateRes = await fetch(`http://127.0.0.1:${port}${API_PATHS.MCP_TOKEN_ROTATE}`, {
      method: "POST",
    });
    expect(rotateRes.status).toBe(200);
    const namedStillWorks = await rpc({ jsonrpc: "2.0", id: 10, method: "tools/list" });
    expect(namedStillWorks.status).toBe(200);
    const freshLegacyToken = services.localSecurity.getSecurityFile().mcp_bearer_token;
    const legacyRejected = await rpc(
      { jsonrpc: "2.0", id: 11, method: "tools/list" },
      freshLegacyToken,
    );
    expect(legacyRejected.status).toBe(401);

    // 6) 全部 MCP 查询与网关拦截均落审计（EC-15 锚点：category=mcp_query）
    const logs = services.store
      .listRecentAuditLogs(100)
      .filter((log) => log.category === "mcp_query");
    expect(
      logs.some((log) => log.operation === "check_readiness" && log.provider === "mcp_http"),
    ).toBe(true);
    expect(logs.some((log) => log.operation === "http_gate_auth" && log.status === "blocked")).toBe(
      true,
    );
  });
});
