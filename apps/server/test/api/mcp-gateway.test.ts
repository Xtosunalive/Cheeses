import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheckAnswerableResponseSchema,
  type McpConnectionInfoResponse,
  McpConnectionInfoResponseSchema,
  McpSearchMemoryOutputSchema,
} from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { createMcpToken } from "../../src/core/collab-sqlite-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { PassageRetrievalService } from "../../src/domains/passages/index.js";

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
    expect(info.tools).toHaveLength(10);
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
        "search_memory",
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

    // 2) tools/list：严格 10 只读工具；工具 description 携带 v3.0 三路确定性排序与 v3.15 search_memory 语义
    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list.status).toBe(200);
    const tools =
      (list.json.result as { tools: Array<{ name: string; description?: string }> }).tools ?? [];
    const toolNames = tools.map((tool) => tool.name);
    expect(toolNames).toHaveLength(10);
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

  it("v3.15 W1 search_memory：HTTP/stdio 同契约、混合命中（第 3 行概念优先 + 第 5 行原段双 null）、重叠去重、降级与审计", async () => {
    const vault = createTempVault("cheeses-mcp-v315-mixed-");
    writeVaultFile(
      vault.realDir,
      "open/kafka-runbook.md",
      [
        "# Kafka Runbook",
        "",
        "Kafka 消费组按分区分配，是消息队列核心概念。",
        "",
        "Kafka 线上积压排查记录：先检查分区再平衡，再扩容消费者。",
        "",
        "精确编号 P18 对应 Kafka 限流阈值变更。",
      ].join("\n"),
    );
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(() => {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    });

    const doc = services.store.getDocumentByRelPath("open/kafka-runbook.md");
    expect(doc).toBeDefined();
    // 仅将第 3 行确认为 Kafka 概念证据，第 5 行保持未关联
    const createRes = await requestWithHeaders(app, "POST", API_PATHS.CONCEPTS, undefined, {
      name: "Kafka",
      summary: "分布式消息队列与事件流平台。",
      key_points: ["消费组按分区分配"],
      evidence: [
        {
          document_id: doc!.document.id,
          relative_path: "open/kafka-runbook.md",
          content_hash: doc!.document.content_hash,
          locator: "L3",
          excerpt: "Kafka 消费组按分区分配，是消息队列核心概念。",
        },
      ],
    });
    expect(createRes.status).toBe(200);
    const kafkaConceptId = (createRes.json as { concept: { id: string } }).concept.id;

    // 开放自定义域 + 开放 open 目录原段授权
    const domainRes = await requestWithHeaders(app, "POST", API_PATHS.DOMAINS, undefined, {
      name: "消息架构",
      linked_concept_ids: [kafkaConceptId],
      linked_doc_ids: [doc!.document.id],
    });
    expect(domainRes.status).toBe(200);
    const openDomainId = (domainRes.json as { domain: { id: string } }).domain.id;
    const policyRes = await requestWithHeaders(
      app,
      "PATCH",
      API_PATHS.SETTINGS_ACCESS_POLICY,
      undefined,
      {
        mcp_exposure: { allowed_domain_ids: [openDomainId] },
        passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
      },
    );
    expect(policyRes.status).toBe(200);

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
    const issued = createMcpToken(services.collab, {
      name: "v3.15 混合命中令牌",
      scopedDomainIds: [openDomainId],
      createdByUserId: "local-owner",
    });

    const callHttpSearchMemory = async (args: Record<string, unknown>) => {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${issued.token}`,
          origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "search_memory", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { structuredContent: unknown } };
      return McpSearchMemoryOutputSchema.parse(body.result.structuredContent);
    };

    // 1) HTTP 混合命中（limit=2）：第 3 行概念证据优先，第 5 行原段双 null，不整篇去重、不补挂概念
    const httpMixed = await callHttpSearchMemory({
      query: "Kafka",
      limit: 2,
      correlation_id: "corr-v315-http-mixed",
    });
    expect(httpMixed.correlation_id).toBe("corr-v315-http-mixed");
    expect(httpMixed.items).toHaveLength(2);
    expect(httpMixed.items[0]?.recall_route).toBe("concept");
    expect(httpMixed.items[0]?.concept_id).toBe(kafkaConceptId);
    expect(httpMixed.items[0]?.concept_name).toBe("Kafka");
    expect(httpMixed.items[0]?.start_line).toBe(3);
    expect(httpMixed.items[0]?.retrieval_status).toBe("exact");
    expect(httpMixed.items[0]?.degraded_reason).toBeNull();

    expect(httpMixed.items[1]?.recall_route).toBe("passage");
    expect(httpMixed.items[1]?.concept_id).toBeNull();
    expect(httpMixed.items[1]?.concept_name).toBeNull();
    expect(httpMixed.items[1]?.start_line).toBe(5);
    expect(httpMixed.items[1]?.retrieval_status).toBe("degraded");
    expect(httpMixed.items[1]?.degraded_reason).toBe("embedding_not_configured");
    expect(httpMixed.retrieval_status).toBe("degraded");
    expect(httpMixed.degraded_reason).toBe("embedding_not_configured");
    // 确认第 3 行原段被同文档重叠去重，不会与第 3 行概念重复出现
    expect(httpMixed.items.filter((card) => card.start_line === 3)).toHaveLength(1);

    // 2) stdio 同契约对照（InMemoryTransport + 相同 scoped auth）
    const stdioServer = services.mcp.buildToolServer("mcp_stdio", {
      kind: "ai_consumer",
      token_id: issued.info.token_id,
      scoped_domain_ids: [openDomainId],
    });
    const stdioClient = new Client({ name: "vitest-v315-stdio", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await stdioServer.connect(serverTransport);
    await stdioClient.connect(clientTransport);
    const stdioRaw = (await stdioClient.callTool({
      name: "search_memory",
      arguments: { query: "Kafka", limit: 2, correlation_id: "corr-v315-stdio-mixed" },
    })) as { structuredContent?: unknown };
    const stdioMixed = McpSearchMemoryOutputSchema.parse(stdioRaw.structuredContent);
    expect({ ...stdioMixed, correlation_id: "normalized" }).toEqual({
      ...httpMixed,
      correlation_id: "normalized",
    });
    await stdioClient.close();
    await stdioServer.close();

    // 3) 精确编号硬短路（P18）：精准检索不报降级
    const exactCodeRes = await callHttpSearchMemory({
      query: "P18",
      limit: 5,
      correlation_id: "corr-v315-exact",
    });
    expect(exactCodeRes.items).toHaveLength(1);
    expect(exactCodeRes.items[0]?.recall_route).toBe("passage");
    expect(exactCodeRes.items[0]?.concept_id).toBeNull();
    expect(exactCodeRes.items[0]?.concept_name).toBeNull();
    expect(exactCodeRes.items[0]?.retrieval_status).toBe("exact");
    expect(exactCodeRes.items[0]?.degraded_reason).toBeNull();
    expect(exactCodeRes.retrieval_status).toBe("exact");
    expect(exactCodeRes.degraded_reason).toBeNull();

    // 4) 精准+语义（hybrid_semantic）与端点不可达降级（embedding_endpoint_unreachable）
    const ownerPassagesRes = await requestWithHeaders(
      app,
      "GET",
      `${API_PATHS.PASSAGES_SEARCH}?q=Kafka&limit=10`,
    );
    expect(ownerPassagesRes.status).toBe(200);
    const targetPassage = (
      ownerPassagesRes.json as { items: Array<{ passage_id: string; start_line: number }> }
    ).items.find((p) => p.start_line === 5);
    expect(targetPassage).toBeDefined();
    services.mcp.attachPassageServices({
      passageRetrieval: new PassageRetrievalService(services.store, () => "test-lib", {
        recall: async () => ({ hits: [{ passage_id: targetPassage!.passage_id, score: 0.92 }] }),
      }),
    });
    const hybridRes = await callHttpSearchMemory({
      query: "消费者积压排查",
      limit: 5,
      correlation_id: "corr-v315-hybrid",
    });
    expect(hybridRes.retrieval_status).toBe("exact_and_semantic");
    expect(hybridRes.degraded_reason).toBeNull();
    expect(hybridRes.route_statuses[1]).toEqual({
      recall_route: "passage",
      retrieval_status: "exact_and_semantic",
      degraded_reason: null,
    });
    expect(hybridRes.items.some((card) => card.retrieval_status === "exact_and_semantic")).toBe(
      true,
    );

    services.mcp.attachPassageServices({
      passageRetrieval: new PassageRetrievalService(services.store, () => "test-lib", {
        recall: async () => ({ hits: [], degraded_reason: "embedding_endpoint_unreachable" }),
      }),
    });
    const unreachableRes = await callHttpSearchMemory({
      query: "Kafka",
      limit: 2,
      correlation_id: "corr-v315-unreachable",
    });
    expect(unreachableRes.retrieval_status).toBe("degraded");
    expect(unreachableRes.degraded_reason).toBe("embedding_endpoint_unreachable");
    expect(unreachableRes.items[1]?.retrieval_status).toBe("degraded");
    expect(unreachableRes.items[1]?.degraded_reason).toBe("embedding_endpoint_unreachable");

    // 5) 审计记录关联 correlation_id 与令牌归因，且纯中文零原文/令牌/英文枚举码泄露
    const logs = services.store
      .listRecentAuditLogs(100)
      .filter((log) => log.operation === "search_memory");
    const httpAudit = logs.find((log) => log.correlation_id === "corr-v315-http-mixed");
    expect(httpAudit).toBeDefined();
    expect(httpAudit?.detail_summary).toContain(`token=${issued.info.token_id}`);
    expect(httpAudit?.detail_summary).toContain("已降级");
    expect(httpAudit?.detail_summary).toContain("未配置向量模型");
    expect(httpAudit?.detail_summary).not.toContain("embedding_not_configured");
    expect(httpAudit?.detail_summary).not.toContain("degraded");
    expect(httpAudit?.detail_summary).not.toContain("再平衡");
    expect(httpAudit?.detail_summary).not.toContain("扩容消费者");
    expect(httpAudit?.detail_summary).not.toContain(issued.token);
  });

  it("v3.15 search_memory HTTP 边界：区间定位、resolved_locator 行号漂移、source_changed 不污染与令牌域隔离", async () => {
    const vault = createTempVault("cheeses-mcp-v315-edge-");
    const rangeDocRel = "open/drift-range.md";
    const shiftDocRel = "open/shift.md";
    writeVaultFile(
      vault.realDir,
      rangeDocRel,
      [
        "# 运维手册",
        "",
        "令牌桶限流第一段规则，关联唯一范围词 rangeanchor。",
        "令牌桶限流第二段补充，包含突发流量阈值说明。",
        "令牌桶限流第三段收尾，记录过载回退步骤。",
        "",
        "独立第七行记录，验证范围定位不会吞掉不重叠原段。",
      ].join("\n"),
    );
    writeVaultFile(
      vault.realDir,
      shiftDocRel,
      [
        "# 队列说明",
        "",
        "队列唯一原句：按分区顺序消费并记录偏移量。",
        "",
        "其他普通说明文字。",
      ].join("\n"),
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(() => {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    });

    const rangeDoc = services.store.getDocumentByRelPath(rangeDocRel)!;
    const shiftDoc = services.store.getDocumentByRelPath(shiftDocRel)!;

    const rangeConceptRes = await requestWithHeaders(app, "POST", API_PATHS.CONCEPTS, undefined, {
      name: "限流策略",
      summary: "保护接口稳定性。",
      key_points: ["令牌桶限流"],
      evidence: [
        {
          document_id: rangeDoc.document.id,
          relative_path: rangeDocRel,
          content_hash: rangeDoc.document.content_hash,
          locator: "L3-L5",
          excerpt: "令牌桶限流第一段规则，关联唯一范围词 rangeanchor。",
        },
      ],
    });
    expect(rangeConceptRes.status).toBe(200);
    const rangeConceptId = (rangeConceptRes.json as { concept: { id: string } }).concept.id;

    const shiftConceptRes = await requestWithHeaders(app, "POST", API_PATHS.CONCEPTS, undefined, {
      name: "顺序消费",
      summary: "消息队列顺序性。",
      key_points: ["分区顺序"],
      evidence: [
        {
          document_id: shiftDoc.document.id,
          relative_path: shiftDocRel,
          content_hash: shiftDoc.document.content_hash,
          locator: "L3",
          excerpt: "队列唯一原句：按分区顺序消费并记录偏移量。",
        },
      ],
    });
    expect(shiftConceptRes.status).toBe(200);
    const shiftConceptId = (shiftConceptRes.json as { concept: { id: string } }).concept.id;

    const otherConceptRes = await requestWithHeaders(app, "POST", API_PATHS.CONCEPTS, undefined, {
      name: "缓存淘汰",
      summary: "LRU 淘汰机制。",
      key_points: ["容量控制"],
    });
    expect(otherConceptRes.status).toBe(200);
    const otherConceptId = (otherConceptRes.json as { concept: { id: string } }).concept.id;

    const domainARes = await requestWithHeaders(app, "POST", API_PATHS.DOMAINS, undefined, {
      name: "稳定性域",
      linked_concept_ids: [rangeConceptId, shiftConceptId],
      linked_doc_ids: [rangeDoc.document.id, shiftDoc.document.id],
    });
    expect(domainARes.status).toBe(200);
    const domainAId = (domainARes.json as { domain: { id: string } }).domain.id;

    const domainBRes = await requestWithHeaders(app, "POST", API_PATHS.DOMAINS, undefined, {
      name: "缓存域",
      linked_concept_ids: [otherConceptId],
    });
    expect(domainBRes.status).toBe(200);
    const domainBId = (domainBRes.json as { domain: { id: string } }).domain.id;

    // 两个域均对全局 MCP 开放，同时开放 open/ 目录原段
    const policyRes = await requestWithHeaders(
      app,
      "PATCH",
      API_PATHS.SETTINGS_ACCESS_POLICY,
      undefined,
      {
        mcp_exposure: { allowed_domain_ids: [domainAId, domainBId] },
        passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
      },
    );
    expect(policyRes.status).toBe(200);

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

    const tokenA = createMcpToken(services.collab, {
      name: "稳定性域令牌",
      scopedDomainIds: [domainAId],
      createdByUserId: "local-owner",
    });
    const tokenB = createMcpToken(services.collab, {
      name: "仅缓存域令牌",
      scopedDomainIds: [domainBId],
      createdByUserId: "local-owner",
    });

    const callSearchMemory = async (bearerToken: string, args: Record<string, unknown>) => {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${bearerToken}`,
          origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "search_memory", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { structuredContent: unknown } };
      return McpSearchMemoryOutputSchema.parse(body.result.structuredContent);
    };

    // 1) 区间定位 L3-L5：概念卡输出真实 [3,5]；命中原段独有词 rangeanchor 时原段卡复用可见概念归属
    const rangeConceptQuery = await callSearchMemory(tokenA.token, {
      query: "限流策略",
      limit: 5,
    });
    expect(rangeConceptQuery.items[0]?.recall_route).toBe("concept");
    expect(rangeConceptQuery.items[0]?.locator).toBe("L3-L5");
    expect(rangeConceptQuery.items[0]?.start_line).toBe(3);
    expect(rangeConceptQuery.items[0]?.end_line).toBe(5);
    expect(rangeConceptQuery.items[0]?.freshness).toBe("fresh");

    const rangePassageReuse = await callSearchMemory(tokenA.token, {
      query: "rangeanchor",
      limit: 5,
    });
    expect(rangePassageReuse.items).toHaveLength(1);
    expect(rangePassageReuse.items[0]?.recall_route).toBe("passage");
    expect(rangePassageReuse.items[0]?.concept_id).toBe(rangeConceptId);
    expect(rangePassageReuse.items[0]?.concept_name).toBe("限流策略");

    // 2) POST /mcp 命名令牌 scoped_domain_ids 隔离：全局开放但不在 tokenB 域内的概念既不出概念卡也不污染原段归属
    const scopedOutPassage = await callSearchMemory(tokenB.token, {
      query: "rangeanchor",
      limit: 5,
    });
    expect(scopedOutPassage.items).toHaveLength(1);
    expect(scopedOutPassage.items[0]?.recall_route).toBe("passage");
    expect(scopedOutPassage.items[0]?.concept_id).toBeNull();
    expect(scopedOutPassage.items[0]?.concept_name).toBeNull();

    const scopedOutConcept = await callSearchMemory(tokenB.token, {
      query: "限流策略",
      limit: 5,
    });
    expect(scopedOutConcept.items.some((card) => card.concept_id === rangeConceptId)).toBe(false);

    // 3) resolved_locator 行号漂移：文首插行将原 L3 推至 L5，新无关段落占住 L3
    writeVaultFile(
      vault.realDir,
      shiftDocRel,
      [
        "# 队列说明",
        "",
        "顺序消费新前言词：完全无关的新段落现在占住了第三行。",
        "",
        "队列唯一原句：按分区顺序消费并记录偏移量。",
        "",
        "其他普通说明文字。",
      ].join("\n"),
    );
    expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

    const shiftedRes = await callSearchMemory(tokenA.token, { query: "顺序消费", limit: 10 });
    const shiftedConceptCard = shiftedRes.items.find((c) => c.recall_route === "concept");
    expect(shiftedConceptCard).toBeDefined();
    expect(shiftedConceptCard?.freshness).toBe("fresh");
    expect(shiftedConceptCard?.locator).toBe("L3");
    expect(shiftedConceptCard?.resolved_locator).toBe("L5");
    expect(shiftedConceptCard?.start_line).toBe(5);
    expect(shiftedConceptCard?.end_line).toBe(5);
    // 第 5 行由概念卡去重（仅 1 条），第 3 行新段落保留为未归属原段卡
    expect(shiftedRes.items.filter((c) => c.start_line === 5)).toHaveLength(1);
    const newL3Passage = shiftedRes.items.find(
      (c) => c.recall_route === "passage" && c.start_line === 3,
    );
    expect(newL3Passage).toBeDefined();
    expect(newL3Passage?.concept_id).toBeNull();
    expect(newL3Passage?.concept_name).toBeNull();

    // 仅命中已迁移到 L5 的原段词（不匹配概念名/简介）：归属必须按 resolved_locator=L5 生效
    const shiftedAttr = await callSearchMemory(tokenA.token, { query: "记录偏移量", limit: 5 });
    expect(shiftedAttr.items).toHaveLength(1);
    expect(shiftedAttr.items[0]?.recall_route).toBe("passage");
    expect(shiftedAttr.items[0]?.start_line).toBe(5);
    expect(shiftedAttr.items[0]?.concept_id).toBe(shiftConceptId);
    expect(shiftedAttr.items[0]?.concept_name).toBe("顺序消费");

    // 4) source_changed 彻底改写文档：旧概念卡标 source_changed 且不吞占、不误归属现行 L3 原段
    writeVaultFile(
      vault.realDir,
      shiftDocRel,
      ["# 队列说明", "", "顺序消费改写新句：独有改写词 rewriteonly 落在原第三行。"].join("\n"),
    );
    expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

    const changedRes = await callSearchMemory(tokenA.token, { query: "顺序消费", limit: 10 });
    const staleConcept = changedRes.items.find((c) => c.recall_route === "concept");
    expect(staleConcept?.freshness).toBe("source_changed");
    expect(staleConcept?.resolved_locator).toBeUndefined();
    const liveRewrittenPassage = changedRes.items.find(
      (c) => c.recall_route === "passage" && c.start_line === 3,
    );
    expect(liveRewrittenPassage).toBeDefined();
    expect(liveRewrittenPassage?.concept_id).toBeNull();
    expect(liveRewrittenPassage?.concept_name).toBeNull();

    const changedPassageOnly = await callSearchMemory(tokenA.token, {
      query: "rewriteonly",
      limit: 5,
    });
    expect(changedPassageOnly.items).toHaveLength(1);
    expect(changedPassageOnly.items[0]?.recall_route).toBe("passage");
    expect(changedPassageOnly.items[0]?.start_line).toBe(3);
    expect(changedPassageOnly.items[0]?.concept_id).toBeNull();
    expect(changedPassageOnly.items[0]?.concept_name).toBeNull();
  });
});
