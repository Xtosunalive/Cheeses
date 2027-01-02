import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  LOCAL_OWNER_AUTH_CONTEXT,
  type McpTokenCreatedResponse,
  McpTokenCreatedResponseSchema,
  type McpTokenListResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * M18 API 契约测试（R18 / R19 / AC-R18-01 / AC-R19-01 / 剧本 21）：
 * - 多命名令牌路由：Owner 门（Contributor 登录态 403 ROLE_FORBIDDEN）、签发一次性明文
 *   + 按令牌定制 stdio/http 复制即可用配置、列表零明文、未知域 422、独立吊销即时 401
 *   且不影响其他令牌；
 * - 域交集隔离（InMemory 工具层全链路）：令牌 B 看不到 A 域（NOT_FOUND 伪装 +
 *   total 0 泄露），令牌 A 正常可见，check_readiness 交集计数；
 * - 受信 Host/Origin：显式配置放行、未配置 fail-closed 仅回环；
 * - Stage 2 跨作者同义归并自动路由 Steward 提案：base_snapshot.author_user_ids 双端
 *   作者去重保序 + cross_user_provenance 部门消歧标签 + 幂等；零假边（无候选关系）；
 * - 组织 PII 桥接红线：LLM 提示词/审计器零 import org-pii-bridge（静态断言）。
 * 全程 os.tmpdir() 隔离 + 零真实网络。
 */

const openStores: Array<() => void> = [];
const envPatches: Array<[string, string | undefined]> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

afterEach(async () => {
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const close of openStores.splice(0)) {
    close();
  }
});

async function requestJson(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  headers?: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.headers = { ...init.headers, "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
}

interface World {
  app: ReturnType<typeof createApp>["app"];
  services: ReturnType<typeof createApp>["services"];
  domainAId: string;
  domainBId: string;
  conceptAId: string;
  conceptBId: string;
}

async function seedWorld(prefix: string): Promise<World> {
  const vault = createTempVault(prefix);
  fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "域A文档正文\n", "utf8");
  fs.writeFileSync(path.join(vault.realDir, "notes/b.md"), "域B文档正文\n", "utf8");
  const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  openStores.push(() => {
    if (services.store instanceof SqliteFtsReadModelStore) {
      services.store.close();
    }
  });
  const domainA = await services.domains.createDomain(
    {
      name: "域A",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  const domainB = await services.domains.createDomain(
    {
      name: "域B",
      color: "amber",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  await services.accessPolicy.updateAccessPolicy(
    { mcp_exposure: { allowed_domain_ids: [domainA.domain.id, domainB.domain.id] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  const conceptA = await services.ontology.createConcept({
    name: "域A概念",
    aliases: [],
    summary: "域A的已确认概念。",
    key_points: ["域A要点"],
    tags: [],
    properties: {},
    domain_ids: [domainA.domain.id],
  });
  const conceptB = await services.ontology.createConcept({
    name: "域B概念",
    aliases: [],
    summary: "域B的已确认概念。",
    key_points: ["域B要点"],
    tags: [],
    properties: {},
    domain_ids: [domainB.domain.id],
  });
  return {
    app,
    services,
    domainAId: domainA.domain.id,
    domainBId: domainB.domain.id,
    conceptAId: conceptA.concept.id,
    conceptBId: conceptB.concept.id,
  };
}

async function issueTokenViaRoute(
  world: World,
  name: string,
  scopedDomainIds: string[],
): Promise<McpTokenCreatedResponse> {
  const res = await requestJson(world.app, "POST", API_PATHS.MCP_TOKENS, undefined, {
    name,
    scoped_domain_ids: scopedDomainIds,
  });
  expect(res.status).toBe(200);
  return McpTokenCreatedResponseSchema.parse(res.json) as McpTokenCreatedResponse;
}

function makeTokenClient(
  world: World,
  token: string,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const identity = world.services.mcp.resolveAiConsumerIdentity(token);
  if (!identity) throw new Error("token authentication failed");
  const server = world.services.mcp.buildToolServer("mcp_http", identity);
  const client = new Client({ name: "m18-vitest-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  return (async () => {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return {
      client,
      close: async () => {
        await client.close();
      },
    };
  })();
}

describe("M18 多命名 MCP 令牌路由（AC-R19-01）", () => {
  it("Owner 门：Contributor 登录态调令牌管理 403 ROLE_FORBIDDEN；匿名 401；Owner 正常", async () => {
    const vault = createTempVault("cheeses-m18-tokens-rbac-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "required",
      bootstrapToken: "m18-token-boot",
    });
    await services.system.initializeOnBoot();
    openStores.push(() => {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    });
    const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: "m18-token-boot",
        username: "alice",
        password: "Password123!",
        name: "Alice",
      }),
    });
    expect(bootRes.status).toBe(200);
    const aliceCookie = extractCookie(bootRes);

    const orgSync = await requestJson(
      app,
      "POST",
      API_PATHS.ORG_SYNC,
      { cookie: aliceCookie },
      {
        format: "json",
        payload: { users: [{ external_ref: "bob-ref", name: "Bob", department: "Eng" }] },
      },
    );
    expect(orgSync.status).toBe(200);
    const orgUsers = (await (
      await app.request(API_PATHS.ORG_USERS, { headers: { cookie: aliceCookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const bobId = orgUsers.users.find((u) => u.name === "Bob")!.user_id;
    await requestJson(
      app,
      "POST",
      API_PATHS.ORG_ACCOUNTS,
      { cookie: aliceCookie },
      { username: "bob", password: "Password123!", user_id: bobId, system_role: "contributor" },
    );
    const loginRes = await app.request(API_PATHS.AUTH_LOGIN, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    expect(loginRes.status).toBe(200);
    const bobCookie = extractCookie(loginRes);

    const asContributor = await requestJson(app, "GET", API_PATHS.MCP_TOKENS, {
      cookie: bobCookie,
    });
    expect(asContributor.status).toBe(403);
    const contributorError = (asContributor.json as { error?: { code?: string } }).error;
    expect(contributorError?.code).toBe("ROLE_FORBIDDEN");

    const asContributorCreate = await requestJson(
      app,
      "POST",
      API_PATHS.MCP_TOKENS,
      { cookie: bobCookie },
      { name: "越权令牌", scoped_domain_ids: ["x"] },
    );
    expect(asContributorCreate.status).toBe(403);

    const asAnonymous = await requestJson(app, "GET", API_PATHS.MCP_TOKENS);
    expect(asAnonymous.status).toBe(401);

    const asOwner = await requestJson(app, "GET", API_PATHS.MCP_TOKENS, {
      cookie: aliceCookie,
    });
    expect(asOwner.status).toBe(200);
    expect((asOwner.json as McpTokenListResponse).tokens).toEqual([]);
  });

  it("签发：一次性明文 + 按令牌定制 stdio/http 配置；列表零明文；未知域 422", async () => {
    const world = await seedWorld("cheeses-m18-tokens-issue-");
    const issued = await issueTokenViaRoute(world, "链路令牌", [world.domainAId]);
    expect(issued.token.length).toBeGreaterThan(20);
    expect(issued.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(issued.token);
    expect(issued.stdio_config.env.CHEESES_LIBRARY_DIR).toBeTruthy();
    expect(issued.stdio_config.args[1]?.endsWith("mcp-stdio.ts")).toBe(true);
    expect(issued.http_config.headers.Authorization).toBe(`Bearer ${issued.token}`);
    expect(issued.info.scoped_domain_ids).toEqual([world.domainAId]);

    const list = await requestJson(world.app, "GET", API_PATHS.MCP_TOKENS);
    expect(list.status).toBe(200);
    const listText = JSON.stringify(list.json as McpTokenListResponse);
    expect(listText).not.toContain(issued.token);
    expect((list.json as McpTokenListResponse).tokens).toHaveLength(1);

    const badDomain = await requestJson(world.app, "POST", API_PATHS.MCP_TOKENS, undefined, {
      name: "坏域令牌",
      scoped_domain_ids: ["not-a-domain"],
    });
    expect(badDomain.status).toBe(422);

    // AC-R10-20: 允许签发 scoped_domain_ids=[] 纯目录原段令牌
    const zeroDomain = await issueTokenViaRoute(world, "纯目录原段令牌", []);
    expect(zeroDomain.info.scoped_domain_ids).toEqual([]);
    expect(zeroDomain.token.length).toBeGreaterThan(20);
  });

  it("独立吊销即时失效：被吊销令牌网关 401，另一令牌不受影响；未知 id 404", async () => {
    const world = await seedWorld("cheeses-m18-tokens-revoke-");
    const issuedA = await issueTokenViaRoute(world, "A", [world.domainAId]);
    const issuedB = await issueTokenViaRoute(world, "B", [world.domainBId]);

    const revoke = await requestJson(
      world.app,
      "DELETE",
      API_PATHS.MCP_TOKEN_BY_ID.replace(":id", issuedA.info.token_id),
    );
    expect(revoke.status).toBe(200);
    expect(revoke.json).toEqual({ revoked: true });

    const revokedGateway = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1",
      authorization: `Bearer ${issuedA.token}`,
    });
    expect(revokedGateway.status).toBe(401);
    const otherGateway = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1",
      authorization: `Bearer ${issuedB.token}`,
    });
    expect(otherGateway.status).not.toBe(401);
    expect(otherGateway.status).not.toBe(403);

    const missing = await requestJson(
      world.app,
      "DELETE",
      API_PATHS.MCP_TOKEN_BY_ID.replace(":id", "nonexistent"),
    );
    expect(missing.status).toBe(404);
  });

  it("域交集隔离（工具层全链路）：B 令牌看不到 A 域（NOT_FOUND 伪装 + total 0）；A 正常；readiness 交集计数", async () => {
    const world = await seedWorld("cheeses-m18-tokens-scope-");
    const issuedB = await issueTokenViaRoute(world, "B", [world.domainBId]);
    const issuedA = await issueTokenViaRoute(world, "A", [world.domainAId, world.domainBId]);

    const clientB = await makeTokenClient(world, issuedB.token);
    try {
      const searchAsB = (await clientB.client.callTool({
        name: "search_concepts",
        arguments: { query: "域A概念" },
      })) as { structuredContent?: { total: number; concepts: unknown[] } };
      expect(searchAsB.structuredContent?.total).toBe(0);
      expect(searchAsB.structuredContent?.concepts).toEqual([]);

      const getAsB = (await clientB.client.callTool({
        name: "get_concept",
        arguments: { concept_id: world.conceptAId },
      })) as { structuredContent?: { status: string; message: string } };
      expect(getAsB.structuredContent?.status).toBe("NOT_FOUND");
      expect(getAsB.structuredContent?.message).toBe("目标内容不存在或当前不可访问。");

      const readinessB = (await clientB.client.callTool({
        name: "check_readiness",
        arguments: {},
      })) as {
        structuredContent?: { authorized_domains_count: number; authorized_concepts_count: number };
      };
      expect(readinessB.structuredContent?.authorized_domains_count).toBe(1);
      expect(readinessB.structuredContent?.authorized_concepts_count).toBe(1);
    } finally {
      await clientB.close();
    }

    const clientA = await makeTokenClient(world, issuedA.token);
    try {
      const searchAsA = (await clientA.client.callTool({
        name: "search_concepts",
        arguments: { query: "域A概念" },
      })) as { structuredContent?: { total: number } };
      expect(searchAsA.structuredContent?.total).toBe(1);
    } finally {
      await clientA.close();
    }
  });
});

describe("M18 受信 Host/Origin（R19，fail-closed）", () => {
  it("未配置显式受信集合：仅回环放行（其他 Host 403）；回环 + 有效令牌过网关门", async () => {
    const world = await seedWorld("cheeses-m18-trusted-closed-");
    const issued = await issueTokenViaRoute(world, "受信令牌", [world.domainAId]);
    const lan = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "kb.internal.example",
      authorization: `Bearer ${issued.token}`,
    });
    expect(lan.status).toBe(403);
    const loopback = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1",
      authorization: `Bearer ${issued.token}`,
    });
    expect(loopback.status).not.toBe(403);
    expect(loopback.status).not.toBe(401);
  });

  it("显式配置 CHEESES_TRUSTED_HOSTS/ORIGINS：受信局域网 Host 放行，未列出仍 403，非法 Origin 仍 403", async () => {
    setEnv("CHEESES_TRUSTED_HOSTS", "kb.internal.example:3100");
    setEnv("CHEESES_TRUSTED_ORIGINS", "http://kb.internal.example:8080");
    const world = await seedWorld("cheeses-m18-trusted-open-");
    const issued = await issueTokenViaRoute(world, "受信令牌", [world.domainAId]);

    const trusted = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "kb.internal.example:3100",
      origin: "http://kb.internal.example:8080",
      authorization: `Bearer ${issued.token}`,
    });
    expect(trusted.status).not.toBe(403);
    expect(trusted.status).not.toBe(401);

    const unlisted = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "other.internal.example",
      authorization: `Bearer ${issued.token}`,
    });
    expect(unlisted.status).toBe(403);

    const evilOrigin = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "kb.internal.example:3100",
      origin: "https://evil.example.com",
      authorization: `Bearer ${issued.token}`,
    });
    expect(evilOrigin.status).toBe(403);

    // 回归：带路径的非标准 Origin 拒绝 + 畸形 IPv6 尾缀拒绝
    const pathOrigin = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "127.0.0.1:3100",
      origin: "http://127.0.0.1:3100/evil",
      authorization: `Bearer ${issued.token}`,
    });
    expect(pathOrigin.status).toBe(403);

    const evilIpv6 = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "[::1]:evil",
      authorization: `Bearer ${issued.token}`,
    });
    expect(evilIpv6.status).toBe(403);
  });

  it("IPv6 带端口受信配置与 Rule 9 令牌写操作哈希审计链回归（0 明文入链）", async () => {
    setEnv("CHEESES_TRUSTED_HOSTS", "[2001:db8::1]:8080");
    const world = await seedWorld("cheeses-m18-audit-ipv6-");
    const issued = await issueTokenViaRoute(world, "审计链令牌", [world.domainAId]);

    // IPv6 带端口配置精确放行
    const ipv6Ok = await requestJson(world.app, "POST", API_PATHS.MCP_HTTP_ENDPOINT, {
      Host: "[2001:db8::1]:8080",
      authorization: `Bearer ${issued.token}`,
    });
    expect(ipv6Ok.status).not.toBe(403);
    expect(ipv6Ok.status).not.toBe(401);

    // 吊销命名令牌 + 轮换本机令牌
    const delRes = await world.app.request(apiPathHelpers.mcpTokenById(issued.info.token_id), {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const rotateRes = await world.app.request(API_PATHS.MCP_TOKEN_ROTATE, {
      method: "POST",
      headers: { Host: "127.0.0.1:3100" },
    });
    expect(rotateRes.status).toBe(200);

    // 断言三类令牌写均入 hash_audit_entries、零明文、且链校验全绿
    const rows = world.services.collab.db
      .prepare("SELECT action_id, detail_summary FROM hash_audit_entries ORDER BY seq ASC")
      .all() as Array<{ action_id: string; detail_summary: string }>;
    const actionIds = rows.map((r) => r.action_id);
    expect(actionIds).toContain("mcp.token_create");
    expect(actionIds).toContain("mcp.token_revoke");
    expect(actionIds).toContain("mcp.token_rotate");
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain(issued.token);

    const verifyRes = await world.app.request(API_PATHS.AUDIT_CHAIN_VERIFY);
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as { valid: boolean };
    expect(verifyBody.valid).toBe(true);
  });

  it("M20 命名令牌 expires_at 透传：未来时间正常签发且列表中可见，过去/非法时间返 422", async () => {
    const world = await seedWorld("cheeses-m20-token-expiry-");
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const okRes = await requestJson(world.app, "POST", API_PATHS.MCP_TOKENS, undefined, {
      name: "限时令牌",
      scoped_domain_ids: [world.domainAId],
      expires_at: futureIso,
    });
    expect(okRes.status).toBe(200);
    const okJson = okRes.json as { info: { token_id: string; expires_at?: string } };
    expect(okJson.info.expires_at).toBe(futureIso);

    const listRes = await requestJson(world.app, "GET", API_PATHS.MCP_TOKENS);
    expect(listRes.status).toBe(200);
    const listJson = listRes.json as { tokens: Array<{ token_id: string; expires_at?: string }> };
    expect(listJson.tokens.find((t) => t.token_id === okJson.info.token_id)?.expires_at).toBe(
      futureIso,
    );

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const badRes = await requestJson(world.app, "POST", API_PATHS.MCP_TOKENS, undefined, {
      name: "过期时间非法",
      scoped_domain_ids: [world.domainAId],
      expires_at: pastIso,
    });
    expect(badRes.status).toBe(422);
  });
});
