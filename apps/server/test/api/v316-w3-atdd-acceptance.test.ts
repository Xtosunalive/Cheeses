import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  LocalModelProbeResponseSchema,
  McpSearchMemoryOutputSchema,
  type McpTokenCreatedResponse,
} from "@cheeses/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v316-w3-atdd-"));
  const realDir = fs.realpathSync(dir);
  tempDirs.push(realDir);
  return realDir;
}

function closeIfPossible(store: unknown): void {
  if (
    store &&
    typeof store === "object" &&
    "close" in store &&
    typeof (store as { close?: unknown }).close === "function"
  ) {
    (store as { close: () => void }).close();
  }
}

async function startLoopbackStub(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ port: number; server: http.Server }> {
  const server = http.createServer(handler);
  activeServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { port: addr.port, server };
}

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

async function setupRequiredOwnerAndContributor(dir: string) {
  const { app, services } = createApp({
    libraryRealDir: dir,
    authMode: "required",
    bootstrapToken: "w3-atdd-boot-token",
    watcherEnabled: false,
  });
  await services.system.initializeOnBoot();

  const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: "w3-atdd-boot-token",
      username: "owner1",
      password: "Password123!",
      name: "Owner One",
    }),
  });
  expect(bootRes.status).toBe(200);
  const ownerCookie = extractCookie(bootRes);

  await app.request(API_PATHS.ORG_SYNC, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      format: "json",
      payload: { users: [{ external_ref: "bob-ref", name: "Bob", department: "Eng" }] },
    }),
  });
  const usersBody = (await (
    await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } })
  ).json()) as { users: Array<{ user_id: string; name: string }> };
  const bobId = usersBody.users.find((u) => u.name === "Bob")!.user_id;

  const acctRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      username: "bob",
      password: "Password123!",
      user_id: bobId,
      system_role: "contributor",
    }),
  });
  expect(acctRes.status).toBe(200);

  const loginRes = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "bob", password: "Password123!" }),
  });
  expect(loginRes.status).toBe(200);
  const contributorCookie = extractCookie(loginRes);

  return { app, services, ownerCookie, contributorCookie };
}

afterEach(async () => {
  Reflect.deleteProperty(process.env, "CHEESES_LOCAL_OLLAMA_PORT");
  Reflect.deleteProperty(process.env, "CHEESES_LOCAL_LMSTUDIO_PORT");
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v3.16 W3 ATDD S1: 0 知识域纯目录原段命名令牌与零概念泄露 (AC-R10-20)", () => {
  it("允许签发 scoped_domain_ids=[] 命名令牌，概念门恒返 0 概念，原段与 search_memory 仅命中开放目录，未知域 422 且吊销即时失效", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "工程复盘"), { recursive: true });
    fs.mkdirSync(path.join(dir, "未开放笔记"), { recursive: true });
    fs.mkdirSync(path.join(dir, "私人日记"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "工程复盘/redis-avalanche.md"),
      "# Redis 缓存雪崩复盘\n\n缓存雪崩触发原因：热点键同时过期并击穿数据库。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "未开放笔记/internal-plan.md"),
      "# 缓存雪崩内部未开放方案\n\n这条未开放目录里的缓存雪崩记录绝对不能被 MCP 查到。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "私人日记/secret.md"),
      "# 缓存雪崩私人笔记\n\n排除目录里的缓存雪崩内容严禁泄露。\n",
      "utf8",
    );

    const { app, services } = createApp({
      libraryRealDir: dir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      // 建自定义知识域与概念并全局开放给 MCP，验证 0 域令牌仍严格 0 概念可见
      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "缓存域",
          description: "缓存专题",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          linked_concept_ids: [],
        }),
      });
      expect(domRes.status).toBe(200);
      const domId = ((await domRes.json()) as { domain: { id: string } }).domain.id;

      const conceptRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "缓存雪崩",
          summary: "大量缓存键同时失效引起瞬时回源冲击。",
          key_points: ["加随机 TTL"],
          domain_ids: [domId],
          aliases: [],
          tags: [],
          properties: {},
        }),
      });
      expect(conceptRes.status).toBe(200);

      // 配置排除目录 + 仅开放「工程复盘」原段 + 全局开放「缓存域」
      const ignRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path_prefix: "私人日记" }),
      });
      expect(ignRes.status).toBe(200);

      const polRes = await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mcp_exposure: { allowed_domain_ids: [domId] },
          passage_exposure: { enabled: true, allowed_dir_prefixes: ["工程复盘"] },
        }),
      });
      expect(polRes.status).toBe(200);

      // 1) 未知知识域 ID 仍 422
      const badDomRes = await app.request(API_PATHS.MCP_TOKENS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "非法域令牌",
          scoped_domain_ids: ["00000000-0000-4000-8000-000000000999"],
        }),
      });
      expect(badDomRes.status).toBe(422);

      // 2) 允许 0 知识域签发纯目录原段命名令牌
      const issueRes = await app.request(API_PATHS.MCP_TOKENS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Claude Code 纯目录",
          scoped_domain_ids: [],
        }),
      });
      expect(issueRes.status).toBe(200);
      const issued = (await issueRes.json()) as McpTokenCreatedResponse;
      expect(issued.info.scoped_domain_ids).toEqual([]);
      expect(issued.token.length).toBeGreaterThan(10);

      // 3) 用该 0 域令牌经 MCP 工具层实测：概念读门 0 概念、原段与 search_memory 仅命中开放目录
      const consumer = services.mcp.resolveAiConsumerIdentity(issued.token);
      expect(consumer).not.toBeNull();
      expect(consumer?.scoped_domain_ids).toEqual([]);

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcpServer = services.mcp.buildToolServer("mcp_http", consumer!);
      await mcpServer.connect(serverTransport);
      const mcpClient = new Client({ name: "w3-atdd-client", version: "1.0.0" });
      await mcpClient.connect(clientTransport);

      try {
        const readinessRaw = await mcpClient.callTool({ name: "check_readiness", arguments: {} });
        const readiness = JSON.parse(
          (readinessRaw.content as Array<{ text: string }>)[0]!.text,
        ) as { authorized_domains_count: number; authorized_concepts_count: number };
        expect(readiness.authorized_domains_count).toBe(0);
        expect(readiness.authorized_concepts_count).toBe(0);

        const conceptsRaw = await mcpClient.callTool({
          name: "search_concepts",
          arguments: { query: "缓存雪崩" },
        });
        const conceptsOut = JSON.parse(
          (conceptsRaw.content as Array<{ text: string }>)[0]!.text,
        ) as { total: number; concepts: unknown[] };
        expect(conceptsOut.total).toBe(0);
        expect(conceptsOut.concepts).toEqual([]);

        const memoryRaw = await mcpClient.callTool({
          name: "search_memory",
          arguments: { query: "缓存雪崩", limit: 10 },
        });
        const memoryOut = McpSearchMemoryOutputSchema.parse(
          JSON.parse((memoryRaw.content as Array<{ text: string }>)[0]!.text),
        );
        expect(memoryOut.items.length).toBeGreaterThanOrEqual(1);
        expect(memoryOut.items.every((item) => item.recall_route === "passage")).toBe(true);
        expect(
          memoryOut.items.every((item) => item.concept_id === null && item.concept_name === null),
        ).toBe(true);
        expect(memoryOut.items.every((item) => item.relative_path.startsWith("工程复盘/"))).toBe(
          true,
        );
      } finally {
        await mcpClient.close();
        await mcpServer.close();
      }

      // 4) 吊销后令牌立即失效（resolveAiConsumerIdentity 返回 null，HTTP /mcp 返回 401）
      const revokeRes = await app.request(`/api/mcp/tokens/${issued.info.token_id}`, {
        method: "DELETE",
      });
      expect(revokeRes.status).toBe(200);
      expect(services.mcp.resolveAiConsumerIdentity(issued.token)).toBeNull();
      const postRevokeHttp = await app.request(API_PATHS.MCP_HTTP_ENDPOINT, {
        method: "POST",
        headers: {
          host: "127.0.0.1:3100",
          authorization: `Bearer ${issued.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect(postRevokeHttp.status).toBe(401);
    } finally {
      closeIfPossible(services.store);
      services.collab.close();
    }
  });
});

describe("v3.16 W3 ATDD S2: POST /api/mcp/preview-memory 仅 Owner 综合记忆预览 (AC-R10-21)", () => {
  it("Owner 可按已保存授权或 0 知识域作用域预览 search_memory，Contributor 返 403 且未认证返 401", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "工程复盘"), { recursive: true });
    fs.mkdirSync(path.join(dir, "未开放笔记"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "工程复盘/timeout.md"),
      "# 网关超时复盘\n\n上游超时导致连接池耗尽，需启用熔断降级。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "未开放笔记/private-timeout.md"),
      "# 网关超时内部稿\n\n未开放目录里的上游超时笔记不应被预览返回。\n",
      "utf8",
    );

    const { app, services, ownerCookie, contributorCookie } =
      await setupRequiredOwnerAndContributor(dir);

    try {
      // 未认证返 401
      const unauthRes = await app.request(API_PATHS.MCP_PREVIEW_MEMORY, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "上游超时" }),
      });
      expect(unauthRes.status).toBe(401);

      // 非 Owner Contributor 返 403 ROLE_FORBIDDEN
      const contribRes = await app.request(API_PATHS.MCP_PREVIEW_MEMORY, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: contributorCookie },
        body: JSON.stringify({ query: "上游超时" }),
      });
      expect(contribRes.status).toBe(403);

      // 建域并开放概念 + 仅开放「工程复盘」原段
      const domId = (
        (await (
          await app.request(API_PATHS.DOMAINS, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: ownerCookie },
            body: JSON.stringify({
              name: "网关域",
              description: "网关治理",
              match_tags: [],
              linked_doc_ids: [],
              linked_dir_prefixes: [],
              linked_concept_ids: [],
            }),
          })
        ).json()) as { domain: { id: string } }
      ).domain.id;

      await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "上游超时",
          summary: "下游等待上游响应超过阈值触发熔断。",
          key_points: ["设置超时阈值"],
          domain_ids: [domId],
          aliases: [],
          tags: [],
          properties: {},
          evidence: [
            {
              document_id: services.store
                .listDocuments()
                .find((d) => d.document.relative_path === "工程复盘/timeout.md")!.document.id,
              relative_path: "工程复盘/timeout.md",
              content_hash: "",
              locator: "L3",
              excerpt: "上游超时导致连接池耗尽，需启用熔断降级。",
            },
          ],
        }),
      });

      await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          mcp_exposure: { allowed_domain_ids: [domId] },
          passage_exposure: { enabled: true, allowed_dir_prefixes: ["工程复盘"] },
        }),
      });

      // Owner 默认全局授权预览：可命中概念证据卡
      const globalRes = await app.request(API_PATHS.MCP_PREVIEW_MEMORY, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ query: "上游超时", limit: 10 }),
      });
      expect(globalRes.status).toBe(200);
      const globalOut = McpSearchMemoryOutputSchema.parse(await globalRes.json());
      expect(globalOut.items.some((i) => i.recall_route === "concept")).toBe(true);
      expect(globalOut.items.every((i) => i.relative_path.startsWith("工程复盘/"))).toBe(true);

      // Owner 传 scoped_domain_ids: []：概念路恒返 0 概念，仅返已开放目录原段
      const zeroDomRes = await app.request(API_PATHS.MCP_PREVIEW_MEMORY, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ query: "上游超时", limit: 10, scoped_domain_ids: [] }),
      });
      expect(zeroDomRes.status).toBe(200);
      const zeroDomOut = McpSearchMemoryOutputSchema.parse(await zeroDomRes.json());
      expect(zeroDomOut.items.length).toBeGreaterThanOrEqual(1);
      expect(zeroDomOut.items.every((i) => i.recall_route === "passage")).toBe(true);
      expect(zeroDomOut.items.every((i) => i.concept_id === null)).toBe(true);
      expect(zeroDomOut.items.every((i) => i.relative_path.startsWith("工程复盘/"))).toBe(true);
    } finally {
      closeIfPossible(services.store);
      services.collab.close();
    }
  });
});

describe("v3.16 W3 ATDD S4: GET /api/ai/models/probe-local 仅 Owner 硬编码回环探测 (AC-R9-18)", () => {
  it("仅 Owner 可调用，探测回环 Ollama/LM Studio 分类返回并忽略任意 URL 参数，超时/关闭平滑返空", async () => {
    const dir = makeVault();
    const { app, services, ownerCookie, contributorCookie } =
      await setupRequiredOwnerAndContributor(dir);

    try {
      const ollamaStub = await startLoopbackStub((req, res) => {
        if (req.url === "/api/tags") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              models: [
                { name: "bge-m3:latest", size: 1_200_000_000 },
                { name: "qwen2.5:7b", size: 4_700_000_000 },
              ],
            }),
          );
          return;
        }
        res.writeHead(404).end();
      });
      const lmStudioStub = await startLoopbackStub((req, res) => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "text-embedding-nomic-embed-text-v1.5" }, { id: "llama-3.2-3b" }],
            }),
          );
          return;
        }
        res.writeHead(404).end();
      });

      process.env.CHEESES_LOCAL_OLLAMA_PORT = String(ollamaStub.port);
      process.env.CHEESES_LOCAL_LMSTUDIO_PORT = String(lmStudioStub.port);

      // 未认证 401
      const unauthRes = await app.request(API_PATHS.AI_MODELS_PROBE_LOCAL);
      expect(unauthRes.status).toBe(401);

      // 非 Owner Contributor 403
      const contribRes = await app.request(API_PATHS.AI_MODELS_PROBE_LOCAL, {
        headers: { cookie: contributorCookie },
      });
      expect(contribRes.status).toBe(403);

      // Owner 正常探测（附加恶意 url 参数仍仅访问硬编码回环端口，零 SSRF）
      const okRes = await app.request(
        `${API_PATHS.AI_MODELS_PROBE_LOCAL}?url=http://169.254.169.254/latest/meta-data`,
        { headers: { cookie: ownerCookie } },
      );
      expect(okRes.status).toBe(200);
      const parsed = LocalModelProbeResponseSchema.parse(await okRes.json());
      expect(parsed.providers.every((p) => p.base_url.startsWith("http://127.0.0.1:"))).toBe(true);
      expect(parsed.providers.filter((p) => p.reachable)).toHaveLength(2);
      const bge = parsed.models.find((m) => m.model === "bge-m3:latest");
      expect(bge).toMatchObject({
        provider: "ollama",
        kind: "embedding",
        recommended: true,
      });
      const qwen = parsed.models.find((m) => m.model === "qwen2.5:7b");
      expect(qwen).toMatchObject({ provider: "ollama", kind: "chat" });
      const nomic = parsed.models.find((m) => m.model === "text-embedding-nomic-embed-text-v1.5");
      expect(nomic).toMatchObject({ provider: "lmstudio", kind: "embedding" });

      // 停服/关闭回环端点时平滑返回空列表（200，不报错阻塞手工填写）
      await new Promise<void>((resolve) => ollamaStub.server.close(() => resolve()));
      await new Promise<void>((resolve) => lmStudioStub.server.close(() => resolve()));
      const emptyRes = await app.request(API_PATHS.AI_MODELS_PROBE_LOCAL, {
        headers: { cookie: ownerCookie },
      });
      expect(emptyRes.status).toBe(200);
      const emptyParsed = LocalModelProbeResponseSchema.parse(await emptyRes.json());
      expect(emptyParsed.providers.every((p) => !p.reachable)).toBe(true);
      expect(emptyParsed.models).toEqual([]);
    } finally {
      closeIfPossible(services.store);
      services.collab.close();
    }
  });
});
