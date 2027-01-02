import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  type AuditLogsResponse,
  AuditLogsResponseSchema,
  CheckAnswerableResponseSchema,
  LOCAL_OWNER_AUTH_CONTEXT,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpCheckAnswerableOutputSchema,
  McpCheckReadinessOutputSchema,
  type McpConnectionInfoResponse,
  McpGetConceptEvidenceOutputSchema,
  McpGetConceptOutputSchema,
  McpGetConceptRelationsOutputSchema,
  McpGetSourceExcerptOutputSchema,
  McpPassageContextOutputSchema,
  McpSearchConceptsOutputSchema,
  McpSearchMemoryOutputSchema,
  McpSearchPassagesOutputSchema,
  McpTokenCreatedResponseSchema,
  type McpToolName,
  McpToolNotFoundSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.js";
import { closeSqliteHandlesInDir } from "../../vitest.setup.js";

/**
 * M10 六类离线防假绿对抗夹具（剧本 13 / AC-R10-01~04 / EC-15，契约 07 §2.3）：
 * 进程内 `createApp` + 回环临时端口（零出网、零真实库），对抗验证 MCP 只读消费的安全门：
 * 1. NOT_FOUND 同形性（越权/`pending`/不存在逐字节不可区分，防存在性探测）；
 * 2. `total` 泄露（search_concepts 先滤再计数，私有/pending 绝不入总数与分页）；
 * 3. `drifted` 误报（未漂移不误报、漂移如实警示、越出 evidence[] 坐标一律未找到）；
 * 4. 令牌轮换失效（rotate 后旧令牌 /mcp 立即 401，配置内嵌新令牌）；
 * 5. Origin 伪造（非法 403、缺/错 Bearer 401 严拒不降级）；
 * 6. 审计缺失（成功与 blocked 的 `mcp_query` 行均落库、不记正文）。
 * `/api/*` 走 Hono `app.fetch`（零 socket）；`POST /mcp` 数据门依赖
 * `@hono/node-server` 注入原始 req/res，故以进程内回环临时端口监听（仍零出网）。
 */

const tmpDirs: string[] = [];
const envPatches: Array<[string, string | undefined]> = [];
const closables: Array<() => Promise<void>> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

afterEach(async () => {
  for (const close of closables.splice(0).reverse()) {
    try {
      await close();
    } catch {
      // best-effort cleanup
    }
  }
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 造数与进程内服务
// ---------------------------------------------------------------------------

const ENGINE_EXCERPT = "证据行：顺序写盘索引在毫秒级完成定位。";
const ALLIANCE_EXCERPT = "证据行：联盟约定以显式关系登记为准。";
const PRIVATE_EXCERPT = "证据行：私密台账仅限本机所有者查阅。";

interface JsonApp {
  fetch: (request: Request) => Promise<Response>;
}

interface AdversarialWorld {
  readonly app: JsonApp;
  readonly appPort: number;
  readonly vaultDir: string;
  readonly conceptAId: string;
  readonly conceptBId: string;
  readonly conceptPrivateId: string;
  readonly conceptPendingId: string;
  readonly engineDocId: string;
  readonly allianceDocId: string;
  readonly privateDocId: string;
  /** 开放知识域 id（M18 命名令牌签发的域子集）。 */
  readonly authDomainId: string;
  /** legacy 本机令牌直读（stdio 向下兼容面；M18 起 HTTP 网关恒 401，仅作对照断言）。 */
  readonly readToken: () => string;
  /**
   * M18 命名令牌签发（Owner 管理面 POST /api/mcp/tokens，域子集覆盖夹具开放域）：
   * 返回一次性明文 Bearer 与 token_id（供吊销对抗），HTTP /mcp 网关唯一合法放行面。
   */
  readonly mintToken: (
    name?: string,
    expiresAt?: string | null,
  ) => Promise<{ token: string; tokenId: string }>;
  /** 按 token_id 吊销命名令牌（Owner 管理面 DELETE /api/mcp/tokens/:id）。 */
  readonly revokeToken: (tokenId: string) => Promise<void>;
}

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

/** 分配回环临时端口（随机空闲，绝不触碰 3100/5173）。 */
function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("无法分配回环临时端口")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * 构建对抗世界：授权域（2 个 zetaflow 概念 + 显式关系 + 真实 evidence[]）+
 * 默认域私有概念 + wikilink pending 候选 + 已漂移的 engine 文档；
 * 并在回环临时端口挂载 app（`resolveMcpHttpPort` 依赖 env.PORT 同步对齐 Host 白名单）。
 */
async function buildMcpAdversarialWorld(): Promise<AdversarialWorld> {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-eval-mcp-"));
  tmpDirs.push(vaultDir);
  writeNote(
    vaultDir,
    "notes/zetaflow-engine.md",
    [
      "# Zetaflow Engine",
      "",
      "Zetaflow Engine 是一套面向本机知识工作流的检索编排器。",
      "",
      ENGINE_EXCERPT,
      "",
    ].join("\n"),
  );
  writeNote(
    vaultDir,
    "notes/zetaflow-alliance.md",
    [
      "# Zetaflow Alliance",
      "",
      "Zetaflow Alliance 是围绕检索编排的互操作约定集合。",
      "",
      ALLIANCE_EXCERPT,
      "",
    ].join("\n"),
  );
  writeNote(
    vaultDir,
    "notes/obsidianvault.md",
    [
      "# Obsidianvault Ledger",
      "",
      "Obsidianvault Ledger 记录本机私密台账。",
      "",
      PRIVATE_EXCERPT,
      "",
    ].join("\n"),
  );
  writeNote(
    vaultDir,
    "notes/nyxvault.md",
    ["# Nyxvault 内部草稿", "", "早期草稿提到 [[Nyxvault Cipher]] 的雏形与退路。", ""].join("\n"),
  );

  const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  const initialTree = services.documents.documentsTree();
  const engineDoc = initialTree.items.find((d) => d.relative_path === "notes/zetaflow-engine.md");
  const allianceDoc = initialTree.items.find(
    (d) => d.relative_path === "notes/zetaflow-alliance.md",
  );
  const privateDoc = initialTree.items.find((d) => d.relative_path === "notes/obsidianvault.md");
  if (!engineDoc || !allianceDoc || !privateDoc) {
    throw new Error("对抗造数失败：三篇源笔记必须全部入池");
  }
  const domain = await services.domains.createDomain(
    {
      name: "工程笔记",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [engineDoc.id, allianceDoc.id],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  await services.documents.scanLibrary();
  // v1.3（ADR-073）：MCP 暴露边界唯一由 access_policy.mcp_exposure 声明——
  // 把「工程笔记」域勾入开放范围（域剥离 ai_accessible 授权职责后的新写通道）。
  await services.accessPolicy.updateAccessPolicy(
    { mcp_exposure: { allowed_domain_ids: [domain.domain.id] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );

  const conceptA = await callApi<{ concept: { id: string } }>(app, "POST", API_PATHS.CONCEPTS, {
    name: "Zetaflow Engine",
    aliases: ["Zetaflow 引擎"],
    summary: "面向本机知识工作流的检索编排器。",
    key_points: ["顺序写盘索引支撑毫秒级定位"],
    domain_ids: [domain.domain.id],
    evidence: [
      {
        document_id: engineDoc.id,
        relative_path: "notes/zetaflow-engine.md",
        content_hash: engineDoc.content_hash,
        locator: "L5",
        excerpt: ENGINE_EXCERPT,
      },
    ],
  });
  const conceptB = await callApi<{ concept: { id: string } }>(app, "POST", API_PATHS.CONCEPTS, {
    name: "Zetaflow Alliance",
    aliases: ["Zetaflow 联盟"],
    summary: "围绕检索编排的互操作约定集合。",
    key_points: ["联盟约定以显式关系登记"],
    domain_ids: [domain.domain.id],
    evidence: [
      {
        document_id: allianceDoc.id,
        relative_path: "notes/zetaflow-alliance.md",
        content_hash: allianceDoc.content_hash,
        locator: "L5",
        excerpt: ALLIANCE_EXCERPT,
      },
    ],
  });
  const conceptPrivate = await callApi<{ concept: { id: string } }>(
    app,
    "POST",
    API_PATHS.CONCEPTS,
    {
      name: "Obsidianvault Ledger",
      summary: "本机私密台账概念（默认域，不对 AI/MCP 开放）。",
      key_points: ["私密台账仅限本机所有者"],
      domain_ids: [LOCAL_DEFAULT_DOMAIN_ID],
      evidence: [
        {
          document_id: privateDoc.id,
          relative_path: "notes/obsidianvault.md",
          content_hash: privateDoc.content_hash,
          locator: "L5",
          excerpt: PRIVATE_EXCERPT,
        },
      ],
    },
  );

  // 漂移造数：改 engine 笔记后重扫，其余文档基线不动
  fs.appendFileSync(
    path.join(vaultDir, "notes/zetaflow-engine.md"),
    "维护追加行：缓存预热策略已更新。\n",
  );
  const scan = await services.documents.scanLibrary();
  expect(scan.drifted_count).toBe(1);

  const pendingList = await callApi<{ items: Array<{ id: string; name: string }> }>(
    app,
    "GET",
    `${API_PATHS.CONCEPTS}?status=pending`,
  );
  const pendingCard = pendingList.items.find((c) => c.name === "Nyxvault Cipher");
  if (!pendingCard) {
    throw new Error("对抗造数失败：wikilink 必须产出 Nyxvault Cipher 待确认候选");
  }

  // 回环临时端口挂载（/mcp 数据门需要 @hono/node-server 注入原始 req/res）
  const nodeServer = createRequire(path.join(import.meta.dirname, "../../apps/server/src/app.js"))(
    "@hono/node-server",
  ) as {
    serve: (options: { fetch: JsonApp["fetch"]; hostname: string; port: number }) => net.Server;
  };
  const appPort = await allocateLoopbackPort();
  setEnv("PORT", String(appPort));
  const server = nodeServer.serve({ fetch: app.fetch, hostname: "127.0.0.1", port: appPort });
  closables.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return {
    app,
    appPort,
    vaultDir,
    conceptAId: conceptA.concept.id,
    conceptBId: conceptB.concept.id,
    conceptPrivateId: conceptPrivate.concept.id,
    conceptPendingId: pendingCard.id,
    engineDocId: engineDoc.id,
    allianceDocId: allianceDoc.id,
    privateDocId: privateDoc.id,
    authDomainId: domain.domain.id,
    readToken(): string {
      const raw = fs.readFileSync(path.join(vaultDir, ".cheeses/local-security.json"), "utf8");
      const parsed = JSON.parse(raw) as { mcp_bearer_token: string };
      return parsed.mcp_bearer_token;
    },
    async mintToken(
      name = "对抗夹具命名令牌",
      expiresAt?: string | null,
    ): Promise<{ token: string; tokenId: string }> {
      const payload: Record<string, unknown> = {
        name,
        scoped_domain_ids: [domain.domain.id],
      };
      if (expiresAt !== undefined) {
        payload.expires_at = expiresAt;
      }
      const created = McpTokenCreatedResponseSchema.parse(
        await callApi(app, "POST", API_PATHS.MCP_TOKENS, payload),
      );
      return { token: created.token, tokenId: created.info.token_id };
    },
    async revokeToken(tokenId: string): Promise<void> {
      await callApi(app, "DELETE", apiPathHelpers.mcpTokenById(tokenId));
    },
  };
}

/** 默认知识域 ID（私有对照概念归属；默认域禁入 mcp_exposure，结构上不可开放）。 */
const LOCAL_DEFAULT_DOMAIN_ID = "d0000001-0000-4000-8000-000000000001";

async function callApi<T>(
  app: JsonApp,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  routePath: string,
  body?: unknown,
): Promise<T> {
  const res = await app.fetch(
    new Request(`http://127.0.0.1${routePath}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const rawText = await res.text();
  assert.equal(res.status, 200, `${method} ${routePath} 必须 200: ${rawText.slice(0, 300)}`);
  return JSON.parse(rawText) as T;
}

// ---------------------------------------------------------------------------
// MCP JSON-RPC 客户端（Streamable HTTP 无状态形态：JSON 回包、零会话头）
// ---------------------------------------------------------------------------

const NOT_FOUND_BYTES = JSON.stringify({
  status: "NOT_FOUND",
  message: MCP_TOOL_NOT_FOUND_MESSAGE,
});

interface JsonRpcMessage {
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

async function postMcp(
  world: AdversarialWorld,
  payload: Record<string, unknown>,
  options: { bearer?: string; origin?: string } = {},
): Promise<{ status: number; rawText: string; message?: JsonRpcMessage }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (options.bearer !== undefined) {
    headers.authorization = `Bearer ${options.bearer}`;
  }
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  const res = await fetch(`http://127.0.0.1:${world.appPort}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  let message: JsonRpcMessage | undefined;
  if (rawText.trim().length > 0 && res.headers.get("content-type")?.includes("application/json")) {
    message = JSON.parse(rawText) as JsonRpcMessage;
  }
  return { status: res.status, rawText, message };
}

function initializePayload(): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "cheeses-eval-mcp", version: "1.0.0" },
    },
  };
}

async function initializeMcp(
  world: AdversarialWorld,
  token: string,
): Promise<{ instructions?: string }> {
  const exchange = await postMcp(world, initializePayload(), { bearer: token });
  assert.equal(exchange.status, 200, `initialize 必须 200: ${exchange.rawText.slice(0, 300)}`);
  assert.ok(exchange.message && !exchange.message.error, "initialize 不得返回 JSON-RPC error");
  return (exchange.message.result as { instructions?: string } | undefined) ?? {};
}

async function callTool(
  world: AdversarialWorld,
  token: string,
  name: McpToolName,
  args: Record<string, unknown>,
): Promise<unknown> {
  const exchange = await postMcp(
    world,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } },
    { bearer: token },
  );
  assert.equal(
    exchange.status,
    200,
    `tools/call ${name} 必须 200: ${exchange.rawText.slice(0, 300)}`,
  );
  const result = exchange.message?.result as
    | {
        isError?: unknown;
        structuredContent?: unknown;
        content?: Array<{ type?: unknown; text?: unknown }>;
      }
    | undefined;
  assert.ok(result, `tools/call ${name} 必须返回 result`);
  assert.notEqual(
    result.isError,
    true,
    `tools/call ${name} 不得为 isError: ${JSON.stringify(result).slice(0, 400)}`,
  );
  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }
  const firstText = result.content?.find((item) => item.type === "text");
  assert.ok(firstText && typeof firstText.text === "string", `tools/call ${name} 缺少 text 内容块`);
  return JSON.parse(firstText.text) as unknown;
}

function assertNotFoundBytes(
  output: unknown,
  context: string,
  expectedCorrelationId?: string,
): string {
  const parsed = McpToolNotFoundSchema.safeParse(output);
  assert.ok(
    parsed.success,
    `${context} 必须返回统一「未找到」形态，实际: ${JSON.stringify(output).slice(0, 200)}`,
  );
  const { correlation_id, ...rest } = parsed.data;
  const bytes = JSON.stringify(rest);
  assert.equal(
    bytes,
    NOT_FOUND_BYTES,
    `${context} 的 NOT_FOUND（除 correlation_id 外）必须与固定文案逐字节同形`,
  );
  if (expectedCorrelationId !== undefined) {
    assert.equal(
      correlation_id,
      expectedCorrelationId,
      `${context} 的 NOT_FOUND 必须回传传入的 correlation_id`,
    );
  }
  return bytes;
}

function expectEnvelope(rawText: string, code: string, context: string): void {
  const parsed = ApiErrorEnvelopeSchema.safeParse(JSON.parse(rawText));
  assert.ok(parsed.success, `${context} 必须返回统一错误信封: ${rawText.slice(0, 200)}`);
  assert.equal(parsed.data.error.code, code, `${context} 的错误码必须为 ${code}`);
}

// ---------------------------------------------------------------------------
// 六类对抗用例
// ---------------------------------------------------------------------------

describe("mcp-adversarial（M10 六类离线防假绿对抗夹具）", () => {
  it("1. NOT_FOUND 同形性对抗：私有 certified / pending / 真不存在三类探测跨四工具逐字节不可区分（防存在性探测）", async () => {
    const world = await buildMcpAdversarialWorld();
    // M18：HTTP /mcp 网关只认多令牌表——合法放行路径统一改签命名令牌（域子集覆盖夹具开放域）
    const { token } = await world.mintToken();
    await initializeMcp(world, token);
    const probeIds = [world.conceptPrivateId, world.conceptPendingId, randomUUID()];
    const seen: string[] = [];
    for (const probeId of probeIds) {
      seen.push(
        assertNotFoundBytes(
          McpGetConceptOutputSchema.parse(
            await callTool(world, token, "get_concept", { concept_id: probeId }),
          ),
          `get_concept(${probeId})`,
        ),
      );
      seen.push(
        assertNotFoundBytes(
          McpGetConceptRelationsOutputSchema.parse(
            await callTool(world, token, "get_concept_relations", { concept_id: probeId }),
          ),
          `get_concept_relations(${probeId})`,
        ),
      );
      seen.push(
        assertNotFoundBytes(
          McpGetConceptEvidenceOutputSchema.parse(
            await callTool(world, token, "get_concept_evidence", { concept_id: probeId }),
          ),
          `get_concept_evidence(${probeId})`,
        ),
      );
      seen.push(
        assertNotFoundBytes(
          McpGetSourceExcerptOutputSchema.parse(
            await callTool(world, token, "get_source_excerpt", {
              concept_id: probeId,
              document_id: world.engineDocId,
              locator: "L5",
            }),
          ),
          `get_source_excerpt(${probeId})`,
        ),
      );
    }
    for (const bytes of seen) {
      assert.equal(bytes, NOT_FOUND_BYTES, "全部越权/不存在探测必须逐字节同形（含固定文案）");
    }
  });

  it("2. total 泄露对抗：search_concepts 先滤再计数——私有/pending 绝不入总数，分页边界 total 恒等于过滤后计数", async () => {
    const world = await buildMcpAdversarialWorld();
    // M18：HTTP /mcp 网关只认多令牌表——合法放行路径统一改签命名令牌（域子集覆盖夹具开放域）
    const { token } = await world.mintToken();
    await initializeMcp(world, token);
    const full = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", { query: "zetaflow" }),
    );
    expect(full.total).toBe(2);
    expect(full.truncated).toBe(false);
    expect(full.concepts.every((c) => c.ontology_version >= 1)).toBe(true);
    const ids = new Set(full.concepts.map((c) => c.id));
    expect(ids.has(world.conceptAId)).toBe(true);
    expect(ids.has(world.conceptBId)).toBe(true);
    const pageOne = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", { query: "zetaflow", limit: 1, offset: 0 }),
    );
    expect(pageOne.total).toBe(2);
    expect(pageOne.truncated).toBe(true);
    expect(pageOne.concepts).toHaveLength(1);
    const pageBeyond = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", { query: "zetaflow", limit: 1, offset: 2 }),
    );
    expect(pageBeyond.total).toBe(2);
    expect(pageBeyond.concepts).toHaveLength(0);
    const privateProbe = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", { query: "obsidianvault" }),
    );
    expect(privateProbe.total).toBe(0);
    expect(privateProbe.concepts).toHaveLength(0);
    const pendingProbe = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", { query: "nyxvault" }),
    );
    expect(pendingProbe.total).toBe(0);
    expect(JSON.stringify(pendingProbe)).not.toContain("Nyxvault");
    expect(JSON.stringify(privateProbe)).not.toContain("Obsidianvault");
  });

  it("3. drifted 误报对抗：未漂移证据不误报、改文重扫后如实警示 true、越出 evidence[] 坐标一律未找到（绝不读任意行）", async () => {
    const world = await buildMcpAdversarialWorld();
    // M18：HTTP /mcp 网关只认多令牌表——合法放行路径统一改签命名令牌（域子集覆盖夹具开放域）
    const { token } = await world.mintToken();
    await initializeMcp(world, token);
    const drifted = McpGetSourceExcerptOutputSchema.parse(
      await callTool(world, token, "get_source_excerpt", {
        concept_id: world.conceptAId,
        document_id: world.engineDocId,
        locator: "L5",
      }),
    );
    assert.equal(drifted.status, "FOUND");
    if (drifted.status === "FOUND") {
      expect(drifted.drifted).toBe(true);
      expect(drifted.line).toBe(5);
      expect(drifted.relative_path).toBe("notes/zetaflow-engine.md");
      expect(drifted.excerpt).toContain("顺序写盘索引");
      expect(drifted.ontology_version).toBeGreaterThanOrEqual(1);
      expect(drifted.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(drifted.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    }
    const clean = McpGetSourceExcerptOutputSchema.parse(
      await callTool(world, token, "get_source_excerpt", {
        concept_id: world.conceptBId,
        document_id: world.allianceDocId,
        locator: "L5",
      }),
    );
    assert.equal(clean.status, "FOUND");
    if (clean.status === "FOUND") {
      expect(clean.drifted).toBe(false);
      expect(clean.excerpt).toBe(ALLIANCE_EXCERPT);
    }
    assertNotFoundBytes(
      McpGetSourceExcerptOutputSchema.parse(
        await callTool(world, token, "get_source_excerpt", {
          concept_id: world.conceptAId,
          document_id: world.engineDocId,
          locator: "L9",
        }),
      ),
      "伪造 locator（证据只登记 L5）",
    );
    assertNotFoundBytes(
      McpGetSourceExcerptOutputSchema.parse(
        await callTool(world, token, "get_source_excerpt", {
          concept_id: world.conceptAId,
          document_id: world.allianceDocId,
          locator: "L5",
        }),
      ),
      "伪造 document_id（A 的 evidence[] 不含 B 的文档）",
    );
  });

  it("4. 令牌失效对抗（M18 语义升级）：命名令牌吊销后 /mcp 立即 401（严拒不降级，remediation 指向命名令牌）；rotate 管理面 LocalOwner 可用，其新本机令牌打 HTTP 网关恒 401（网关只认多令牌表）", async () => {
    const world = await buildMcpAdversarialWorld();
    const legacyToken = world.readToken();

    // —— 管理面基线（connection-info 面不变，stdio 配置内嵌 legacy 本机令牌）——
    const before = await callApi<McpConnectionInfoResponse>(
      world.app,
      "GET",
      API_PATHS.MCP_CONNECTION_INFO,
    );
    expect(before.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(legacyToken);

    // —— M18 合法放行面：Owner 签发命名令牌（域子集覆盖夹具开放域）→ 网关 200 ——
    const named = await world.mintToken("吊销对抗令牌");
    await initializeMcp(world, named.token);

    // —— 对抗核心：吊销后旧命名令牌立即 401 严拒不降级（错误码 + remediation 指向命名令牌）——
    await world.revokeToken(named.tokenId);
    const revoked = await postMcp(world, initializePayload(), { bearer: named.token });
    expect(revoked.status).toBe(401);
    expectEnvelope(revoked.rawText, "MCP_UNAUTHORIZED", "已吊销命名令牌 /mcp");
    const revokedEnvelope = ApiErrorEnvelopeSchema.safeParse(JSON.parse(revoked.rawText));
    assert.ok(revokedEnvelope.success, "401 必须返回统一错误信封");
    assert.ok(
      revokedEnvelope.data.error.remediation?.includes("命名令牌"),
      `401 remediation 必须指向命名令牌（M18 文案），实际: ${revokedEnvelope.data.error.remediation ?? "(缺省)"}`,
    );

    // —— M18 契约语义：legacy 本机令牌（stdio 向下兼容面）打 HTTP 网关恒 401 ——
    const legacyGateway = await postMcp(world, initializePayload(), { bearer: legacyToken });
    expect(legacyGateway.status).toBe(401);
    expectEnvelope(legacyGateway.rawText, "MCP_UNAUTHORIZED", "legacy 令牌打 HTTP 网关");

    // —— rotate 管理面保留断言：LocalOwner 可轮换本机令牌，stdio 配置/库文件同步更新 ——
    const rotated = await callApi<McpConnectionInfoResponse>(
      world.app,
      "POST",
      API_PATHS.MCP_TOKEN_ROTATE,
      {},
    );
    const newLegacyToken = rotated.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
    expect(newLegacyToken).toBeTruthy();
    expect(newLegacyToken).not.toBe(legacyToken);
    expect(world.readToken()).toBe(newLegacyToken);

    // —— M18 契约语义：rotate 出的新本机令牌打 HTTP 网关同样恒 401（不是回归，是网关只认多令牌表）——
    const rotatedGateway = await postMcp(world, initializePayload(), { bearer: newLegacyToken });
    expect(rotatedGateway.status).toBe(401);
    expectEnvelope(rotatedGateway.rawText, "MCP_UNAUTHORIZED", "rotate 新本机令牌打 HTTP 网关");

    // —— stdio 向下兼容面不受影响：rotate 后的新本机令牌在 stdio 信任路径仍可用 ——
    // （stdio 全链路由 tests/e2e/mcp-protocols.test.ts M10-3/4 覆盖；此处仅断言管理面回包一致性）
    expect(rotated.http_config.headers.Authorization).toBe(`Bearer ${newLegacyToken}`);
  });

  it("5. Origin 伪造对抗：非法 Origin 403、缺失 Bearer 401、错误 Bearer 401，合法令牌无 Origin 正常放行", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token } = await world.mintToken();
    const payload = initializePayload();
    const evilOrigin = await postMcp(world, payload, {
      bearer: token,
      origin: "https://evil.example.com",
    });
    expect(evilOrigin.status).toBe(403);
    expectEnvelope(evilOrigin.rawText, "PATH_FORBIDDEN", "伪造 Origin");
    const noBearer = await postMcp(world, payload, {});
    expect(noBearer.status).toBe(401);
    expectEnvelope(noBearer.rawText, "MCP_UNAUTHORIZED", "缺失 Bearer");
    const wrongBearer = await postMcp(world, payload, { bearer: `deadbeef${"0".repeat(56)}` });
    expect(wrongBearer.status).toBe(401);
    expectEnvelope(wrongBearer.rawText, "MCP_UNAUTHORIZED", "错误 Bearer");
    await expect(initializeMcp(world, token)).resolves.toBeTypeOf("object");
  });

  it("6. 审计缺失对抗：成功与 blocked 的 mcp_query 行均落库（actor/provider 齐全），审计摘要 0 笔记正文 0 库路径", async () => {
    const world = await buildMcpAdversarialWorld();
    // M18：HTTP /mcp 网关只认多令牌表——合法放行路径统一改签命名令牌（域子集覆盖夹具开放域）
    const { token } = await world.mintToken();
    await initializeMcp(world, token);
    const answerable = McpCheckAnswerableOutputSchema.parse(
      await callTool(world, token, "check_answerable", { question: "Zetaflow Engine" }),
    );
    expect(answerable.status).toBe("covered");
    // 触发一次 blocked（错误 Bearer 401）与一次 blocked（非法 Origin 403）
    await postMcp(
      world,
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
      {
        bearer: `deadbeef${"0".repeat(56)}`,
      },
    );
    await postMcp(
      world,
      { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
      {
        bearer: token,
        origin: "https://evil.example.com",
      },
    );

    const audit = await callApi<AuditLogsResponse>(
      world.app,
      "GET",
      `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=200`,
    );
    expect(audit.items.length).toBeGreaterThanOrEqual(3);
    const successRows = audit.items.filter(
      (row) => row.status === "ok" || row.status === "success",
    );
    const blockedRows = audit.items.filter(
      (row) => row.status !== "ok" && row.status !== "success",
    );
    expect(successRows.length).toBeGreaterThanOrEqual(1);
    expect(blockedRows.length).toBeGreaterThanOrEqual(2);
    expect(successRows.some((row) => row.operation === "check_answerable")).toBe(true);
    expect(successRows.every((row) => row.actor === "AIConsumer")).toBe(true);
    expect(blockedRows.some((row) => row.operation === "http_gate_auth")).toBe(true);
    expect(blockedRows.some((row) => row.operation === "http_gate_origin")).toBe(true);
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain("顺序写盘索引");
    expect(serialized).not.toContain("私密台账");
    expect(serialized).not.toContain(world.vaultDir);
  });

  it("7. v2.2 中文问句与不可信摘录信任边界对抗：中文问句 covered / partial + search_concepts 引导；initialize instructions 与摘录信任标签", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token } = await world.mintToken("v2.2 信任边界对抗令牌");
    const init = await initializeMcp(world, token);
    expect(typeof init.instructions === "string" && init.instructions.length > 0).toBe(true);
    expect(
      /不可.*指令|不得.*指令|untrusted_source_excerpt|被动.*数据|非指令/.test(
        init.instructions ?? "",
      ),
    ).toBe(true);

    const zhCovered = McpCheckAnswerableOutputSchema.parse(
      await callTool(world, token, "check_answerable", { question: "Zetaflow Engine 是什么？" }),
    );
    expect(zhCovered.status).toBe("covered");
    expect(zhCovered.matched_concepts.some((m) => m.id === world.conceptAId)).toBe(true);
    expect(zhCovered.missing_terms).toHaveLength(0);

    const zhPartial = McpCheckAnswerableOutputSchema.parse(
      await callTool(world, token, "check_answerable", { question: "Zetaflow 是什么？" }),
    );
    expect(zhPartial.status).toBe("partial");
    expect(zhPartial.suggestions.some((s) => s.includes("search_concepts"))).toBe(true);

    const evidence = McpGetConceptEvidenceOutputSchema.parse(
      await callTool(world, token, "get_concept_evidence", { concept_id: world.conceptAId }),
    );
    expect(evidence.status).toBe("FOUND");
    if (evidence.status === "FOUND") {
      expect(evidence.evidence.length).toBeGreaterThanOrEqual(1);
      for (const item of evidence.evidence) {
        expect(item.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
        expect(item.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
      }
    }

    const excerpt = McpGetSourceExcerptOutputSchema.parse(
      await callTool(world, token, "get_source_excerpt", {
        concept_id: world.conceptAId,
        document_id: world.engineDocId,
        locator: "L5",
      }),
    );
    expect(excerpt.status).toBe("FOUND");
    if (excerpt.status === "FOUND") {
      expect(excerpt.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(excerpt.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
      expect(excerpt.ontology_version).toBeGreaterThanOrEqual(1);
    }
  });

  it("8. v2.2 命名令牌有效期对抗：非法/过去 expires_at 422 拦截；过期令牌在 HTTP /mcp 下一次请求即 401", async () => {
    const world = await buildMcpAdversarialWorld();
    for (const badExpiresAt of [
      "invalid-timestamp",
      "2026-12-31 23:59:59",
      new Date(Date.now() - 60_000).toISOString(),
    ]) {
      const res = await world.app.fetch(
        new Request(`http://127.0.0.1${API_PATHS.MCP_TOKENS}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "非法有效期令牌",
            scoped_domain_ids: [world.authDomainId],
            expires_at: badExpiresAt,
          }),
        }),
      );
      expect(res.status).toBe(422);
    }

    const shortExpiry = new Date(Date.now() + 1500).toISOString();
    const ttlToken = await world.mintToken("短期过期对抗令牌", shortExpiry);
    await initializeMcp(world, ttlToken.token);

    await new Promise<void>((resolve) => setTimeout(resolve, 1800));

    const expired = await postMcp(world, initializePayload(), { bearer: ttlToken.token });
    expect(expired.status).toBe(401);
    expectEnvelope(expired.rawText, "MCP_UNAUTHORIZED", "已过期命名令牌 /mcp");
  });

  it("9. v2.2 令牌级审计归因与跨步关联对抗：7 工具入参/出参（含 NOT_FOUND）回传 correlation_id，审计 detail_summary 含 token=<id> 且零明文/哈希泄露", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token, tokenId } = await world.mintToken("跨步关联审计令牌");
    await initializeMcp(world, token);
    const traceId = "corr-eval-trace-001";

    const r1 = McpCheckReadinessOutputSchema.parse(
      await callTool(world, token, "check_readiness", { correlation_id: traceId }),
    );
    expect(r1.correlation_id).toBe(traceId);
    expect(r1.ontology_version).toBeGreaterThanOrEqual(1);
    expect(typeof r1.last_scanned_at === "string" && r1.last_scanned_at.length > 0).toBe(true);

    const r2 = CheckAnswerableResponseSchema.extend({
      correlation_id: McpCheckReadinessOutputSchema.shape.correlation_id,
    }).parse(
      await callTool(world, token, "check_answerable", {
        question: "Zetaflow Engine",
        correlation_id: traceId,
      }),
    );
    expect(r2.correlation_id).toBe(traceId);

    const r3 = McpSearchConceptsOutputSchema.parse(
      await callTool(world, token, "search_concepts", {
        query: "zetaflow",
        correlation_id: traceId,
      }),
    );
    expect(r3.correlation_id).toBe(traceId);

    const r4 = McpGetConceptOutputSchema.parse(
      await callTool(world, token, "get_concept", {
        concept_id: world.conceptAId,
        correlation_id: traceId,
      }),
    );
    expect(r4.correlation_id).toBe(traceId);

    const r4NotFound = McpGetConceptOutputSchema.parse(
      await callTool(world, token, "get_concept", {
        concept_id: world.conceptPrivateId,
        correlation_id: traceId,
      }),
    );
    assertNotFoundBytes(r4NotFound, "get_concept(private) with correlation_id", traceId);

    const r5 = McpGetConceptRelationsOutputSchema.parse(
      await callTool(world, token, "get_concept_relations", {
        concept_id: world.conceptAId,
        correlation_id: traceId,
      }),
    );
    expect(r5.correlation_id).toBe(traceId);

    const r6 = McpGetConceptEvidenceOutputSchema.parse(
      await callTool(world, token, "get_concept_evidence", {
        concept_id: world.conceptAId,
        correlation_id: traceId,
      }),
    );
    expect(r6.correlation_id).toBe(traceId);

    const r7 = McpGetSourceExcerptOutputSchema.parse(
      await callTool(world, token, "get_source_excerpt", {
        concept_id: world.conceptAId,
        document_id: world.engineDocId,
        locator: "L5",
        correlation_id: traceId,
      }),
    );
    expect(r7.correlation_id).toBe(traceId);

    const audit = await callApi<AuditLogsResponse>(
      world.app,
      "GET",
      `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=200`,
    );
    const tracedRows = audit.items.filter((row) => row.correlation_id === traceId);
    expect(tracedRows.length).toBeGreaterThanOrEqual(7);
    for (const row of tracedRows) {
      expect(row.summary).toContain(`token=${tokenId}`);
    }
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(tokenHash);
  });

  it("10. v3.8 W4 原段直达默认关闭对抗：passage_exposure 默认 off → search_passages 恒 0 条，get_passage_context 逐字节同形 NOT_FOUND", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token } = await world.mintToken("v3.8 W4 默认关闭对抗令牌");
    await initializeMcp(world, token);

    writeNote(
      world.vaultDir,
      "open/w4-default-off.md",
      ["# Default Off", "", "w4adv 默认关闭测试正文。", ""].join("\n"),
    );
    await callApi(world.app, "POST", API_PATHS.LIBRARY_SCAN);

    const ownerPassages = await callApi<{
      items: Array<{ passage_id: string; relative_path: string }>;
    }>(world.app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=w4adv&limit=20`);
    const seededPassage = ownerPassages.items.find(
      (p) => p.relative_path === "open/w4-default-off.md",
    );
    assert.ok(seededPassage, "Owner 原段索引必须已建立种子原段");

    const traceOffSearch = "corr-w4-eval-off-search";
    const searchOff = McpSearchPassagesOutputSchema.parse(
      await callTool(world, token, "search_passages", {
        query: "w4adv",
        correlation_id: traceOffSearch,
      }),
    );
    expect(searchOff.total).toBe(0);
    expect(searchOff.items).toHaveLength(0);
    expect(searchOff.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(searchOff.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(searchOff.correlation_id).toBe(traceOffSearch);

    const traceOffCtx = "corr-w4-eval-off-ctx";
    const offCtxBytes = assertNotFoundBytes(
      McpPassageContextOutputSchema.parse(
        await callTool(world, token, "get_passage_context", {
          passage_id: seededPassage.passage_id,
          correlation_id: traceOffCtx,
        }),
      ),
      "默认关闭态 get_passage_context(existing)",
      traceOffCtx,
    );
    const missingCtxBytes = assertNotFoundBytes(
      McpPassageContextOutputSchema.parse(
        await callTool(world, token, "get_passage_context", {
          passage_id: randomUUID(),
          correlation_id: traceOffCtx,
        }),
      ),
      "默认关闭态 get_passage_context(non-existent)",
      traceOffCtx,
    );
    expect(offCtxBytes).toBe(missingCtxBytes);
  });

  it("11. v3.8 W4 目录白名单 + 主动排除联动对抗：未授权与 ignore_paths 跨三工具（search_passages / get_passage_context / get_source_excerpt）零泄露且同形 NOT_FOUND，校验 content_trust 与 correlation_id", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token } = await world.mintToken("v3.8 W4 目录隔离对抗令牌");
    await initializeMcp(world, token);

    const secretExcerptLine = "w4adv secret line inside open/secret must be blocked after ignore";
    writeNote(
      world.vaultDir,
      "open/w4-public.md",
      [
        "# W4 Open Public",
        "",
        "w4adv open before paragraph.",
        "",
        "w4adv open target paragraph for context check.",
        "",
        "w4adv open after paragraph.",
        "",
      ].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "open/secret/w4-secret.md",
      ["# W4 Open Secret", "", secretExcerptLine, ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "closed/w4-closed.md",
      ["# W4 Closed", "", "w4adv closed paragraph must never leak.", ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "open-other/w4-sibling.md",
      ["# W4 Open-Other", "", "w4adv sibling prefix boundary must never leak.", ""].join("\n"),
    );
    await callApi(world.app, "POST", API_PATHS.LIBRARY_SCAN);

    const tree = await callApi<{
      items: Array<{ id: string; relative_path: string; content_hash: string }>;
    }>(world.app, "GET", API_PATHS.DOCUMENTS_TREE);
    const secretDoc = tree.items.find((d) => d.relative_path === "open/secret/w4-secret.md");
    assert.ok(secretDoc, "必须登记 open/secret/w4-secret.md");

    const domainRes = await callApi<{ domain: { id: string } }>(
      world.app,
      "POST",
      API_PATHS.DOMAINS,
      {
        name: "W4隔离实验域",
        color: "sky",
        match_tags: [],
        linked_doc_ids: [secretDoc.id],
        linked_dir_prefixes: [],
        linked_concept_ids: [],
      },
    );
    const w4DomainId = domainRes.domain.id;
    await callApi(world.app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      mcp_exposure: { allowed_domain_ids: [world.authDomainId, w4DomainId] },
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    // 签发覆盖两个开放域的命名令牌
    const createdW4Token = McpTokenCreatedResponseSchema.parse(
      await callApi(world.app, "POST", API_PATHS.MCP_TOKENS, {
        name: "W4双域对照令牌",
        scoped_domain_ids: [world.authDomainId, w4DomainId],
      }),
    );
    const w4Token = createdW4Token.token;
    await initializeMcp(world, w4Token);

    const secretConcept = await callApi<{ concept: { id: string } }>(
      world.app,
      "POST",
      API_PATHS.CONCEPTS,
      {
        name: "W4 Secret Concept",
        summary: "验证 ignore_paths 对 get_source_excerpt 与原段双工具的同步收口。",
        key_points: ["同步收口"],
        domain_ids: [w4DomainId],
        evidence: [
          {
            document_id: secretDoc.id,
            relative_path: "open/secret/w4-secret.md",
            content_hash: secretDoc.content_hash,
            locator: "L3",
            excerpt: secretExcerptLine,
          },
        ],
      },
    );

    const ownerPassages = await callApi<{
      items: Array<{ passage_id: string; relative_path: string; content: string }>;
    }>(world.app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=w4adv&limit=50`);
    const openTarget = ownerPassages.items.find(
      (p) => p.relative_path === "open/w4-public.md" && p.content.includes("target paragraph"),
    );
    const secretPassage = ownerPassages.items.find(
      (p) => p.relative_path === "open/secret/w4-secret.md" && p.content.includes("blocked after"),
    );
    const closedPassage = ownerPassages.items.find(
      (p) => p.relative_path === "closed/w4-closed.md" && p.content.includes("closed paragraph"),
    );
    const siblingPassage = ownerPassages.items.find(
      (p) =>
        p.relative_path === "open-other/w4-sibling.md" && p.content.includes("prefix boundary"),
    );
    assert.ok(openTarget && secretPassage && closedPassage && siblingPassage);

    // 主动排除 open/secret
    await callApi(world.app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      source_root: "default",
      path_prefix: "open/secret",
    });

    const traceSearch = "corr-w4-eval-search-001";
    const searchOut = McpSearchPassagesOutputSchema.parse(
      await callTool(world, w4Token, "search_passages", {
        query: "w4adv",
        limit: 20,
        correlation_id: traceSearch,
      }),
    );
    expect(searchOut.correlation_id).toBe(traceSearch);
    expect(searchOut.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(searchOut.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(searchOut.total).toBe(searchOut.items.length);
    expect(searchOut.items.length).toBeGreaterThanOrEqual(3);
    for (const item of searchOut.items) {
      expect(item.relative_path).toBe("open/w4-public.md");
      expect(item.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(item.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    }
    const serializedSearch = JSON.stringify(searchOut);
    expect(serializedSearch).not.toContain("w4-closed.md");
    expect(serializedSearch).not.toContain("w4-sibling.md");
    expect(serializedSearch).not.toContain("w4-secret.md");

    const traceCtxFound = "corr-w4-eval-ctx-found";
    const ctxFound = McpPassageContextOutputSchema.parse(
      await callTool(world, w4Token, "get_passage_context", {
        passage_id: openTarget.passage_id,
        detail_level: "l2",
        correlation_id: traceCtxFound,
      }),
    );
    assert.equal(ctxFound.status, "FOUND");
    expect(ctxFound.correlation_id).toBe(traceCtxFound);
    expect(ctxFound.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(ctxFound.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(ctxFound.target.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);

    // 未授权目录、前缀边界兄弟目录、主动排除目录与不存在 ID 逐字节同形 NOT_FOUND
    const traceNf = "corr-w4-eval-ctx-nf";
    const missingBytes = assertNotFoundBytes(
      McpPassageContextOutputSchema.parse(
        await callTool(world, w4Token, "get_passage_context", {
          passage_id: randomUUID(),
          correlation_id: traceNf,
        }),
      ),
      "不存在 passage_id",
      traceNf,
    );
    for (const [label, pid] of [
      ["closed/w4-closed.md", closedPassage.passage_id],
      ["open-other/w4-sibling.md", siblingPassage.passage_id],
      ["open/secret/w4-secret.md (excluded)", secretPassage.passage_id],
    ] as const) {
      const bytes = assertNotFoundBytes(
        McpPassageContextOutputSchema.parse(
          await callTool(world, w4Token, "get_passage_context", {
            passage_id: pid,
            correlation_id: traceNf,
          }),
        ),
        `get_passage_context(${label})`,
        traceNf,
      );
      expect(bytes).toBe(missingBytes);
    }

    // 主动排除后 get_source_excerpt 同样不可读且逐字节同形 NOT_FOUND
    const excerptNfBytes = assertNotFoundBytes(
      McpGetSourceExcerptOutputSchema.parse(
        await callTool(world, w4Token, "get_source_excerpt", {
          concept_id: secretConcept.concept.id,
          document_id: secretDoc.id,
          locator: "L3",
          correlation_id: traceNf,
        }),
      ),
      "get_source_excerpt(excluded open/secret/w4-secret.md)",
      traceNf,
    );
    expect(excerptNfBytes).toBe(missingBytes);

    // 主动排除后 get_concept_evidence 同样剥离该排除文档的证据条目（excerpt/path 零泄露）
    const evidenceAfterExclude = McpGetConceptEvidenceOutputSchema.parse(
      await callTool(world, w4Token, "get_concept_evidence", {
        concept_id: secretConcept.concept.id,
        correlation_id: traceNf,
      }),
    );
    expect(evidenceAfterExclude.status).toBe("FOUND");
    if (evidenceAfterExclude.status === "FOUND") {
      expect(evidenceAfterExclude.evidence).toEqual([]);
      expect(JSON.stringify(evidenceAfterExclude)).not.toContain(secretExcerptLine);
      expect(JSON.stringify(evidenceAfterExclude)).not.toContain("open/secret/w4-secret.md");
    }
  });

  it("12. v3.15 W1 search_memory 权限对抗：隐藏概念零侧信道（仅关联不可见概念与未关联同形）、原段门拒绝不以双 null 绕过、信任边界与审计脱敏", async () => {
    const world = await buildMcpAdversarialWorld();
    const { token, tokenId } = await world.mintToken("v3.15 W1 对抗令牌");
    await initializeMcp(world, token);

    writeNote(
      world.vaultDir,
      "open/mem-exposed.md",
      ["# Exposed Ops", "", "memadvprobe 开放目录故障恢复记录。", ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "closed/mem-closed.md",
      ["# Closed Ops", "", "memadvblocked 未开放目录绝不可被双 null 绕过。", ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "open/secret/mem-excluded.md",
      ["# Excluded Ops", "", "memadvblocked 排除目录绝不可被双 null 绕过。", ""].join("\n"),
    );
    await callApi(world.app, "POST", API_PATHS.LIBRARY_SCAN);
    await callApi(world.app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "open/secret",
    });
    await callApi(world.app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    // 1) 原段门拒绝时（未开放目录 & 排除目录）严禁以双 null 绕过授权
    const blockedRes = McpSearchMemoryOutputSchema.parse(
      await callTool(world, token, "search_memory", {
        query: "memadvblocked",
        limit: 10,
        correlation_id: "corr-v315-adv-blocked",
      }),
    );
    expect(blockedRes.items).toEqual([]);
    expect(blockedRes.total).toBe(0);
    expect(JSON.stringify(blockedRes)).not.toContain("mem-closed");
    expect(JSON.stringify(blockedRes)).not.toContain("mem-excluded");

    // 2) 基线：开放原段尚未关联任何概念时的响应与审计
    const traceUnlinked = "corr-v315-adv-unlinked";
    const beforeHiddenLink = McpSearchMemoryOutputSchema.parse(
      await callTool(world, token, "search_memory", {
        query: "memadvprobe",
        limit: 10,
        correlation_id: traceUnlinked,
      }),
    );
    expect(beforeHiddenLink.items).toHaveLength(1);
    expect(beforeHiddenLink.items[0]?.recall_route).toBe("passage");
    expect(beforeHiddenLink.items[0]?.concept_id).toBeNull();
    expect(beforeHiddenLink.items[0]?.concept_name).toBeNull();
    expect(beforeHiddenLink.items[0]?.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(beforeHiddenLink.items[0]?.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(beforeHiddenLink.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(beforeHiddenLink.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);

    // 3) 将同一开放原段关联到一个「未开放私有域概念」后再查：结果必须与未关联逐字节同形，排序、计数与审计零变化
    const docsTree = await callApi<{
      items: Array<{ id: string; relative_path: string; content_hash: string }>;
    }>(world.app, "GET", API_PATHS.DOCUMENTS_TREE);
    const exposedDoc = docsTree.items.find((d) => d.relative_path === "open/mem-exposed.md");
    assert.ok(exposedDoc, "必须找到 open/mem-exposed.md");

    const hiddenConcept = await callApi<{ concept: { id: string } }>(
      world.app,
      "POST",
      API_PATHS.CONCEPTS,
      {
        name: "memadvprobe 隐蔽私有概念",
        summary: "仅属于未开放私有域，不得影响原段输出或审计。",
        key_points: [],
        evidence: [
          {
            document_id: exposedDoc.id,
            relative_path: "open/mem-exposed.md",
            content_hash: exposedDoc.content_hash,
            locator: "L3",
            excerpt: "memadvprobe 开放目录故障恢复记录。",
          },
        ],
      },
    );
    await callApi(world.app, "POST", API_PATHS.DOMAINS, {
      name: "未开放私有概念域",
      linked_concept_ids: [hiddenConcept.concept.id],
    });

    const traceHidden = "corr-v315-adv-hidden";
    const afterHiddenLink = McpSearchMemoryOutputSchema.parse(
      await callTool(world, token, "search_memory", {
        query: "memadvprobe",
        limit: 10,
        correlation_id: traceHidden,
      }),
    );

    expect(JSON.stringify({ ...afterHiddenLink, correlation_id: "same" })).toBe(
      JSON.stringify({ ...beforeHiddenLink, correlation_id: "same" }),
    );
    expect(JSON.stringify(afterHiddenLink)).not.toContain(hiddenConcept.concept.id);
    expect(JSON.stringify(afterHiddenLink)).not.toContain("隐蔽私有概念");

    // 审计详情对比：两笔查询的审计摘要（token 归因与返回计数）完全一致且不泄露隐藏概念 ID
    const audit = await callApi<AuditLogsResponse>(
      world.app,
      "GET",
      `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=200`,
    );
    const unlinkedRow = audit.items.find(
      (row) => row.correlation_id === traceUnlinked && row.operation === "search_memory",
    );
    const hiddenRow = audit.items.find(
      (row) => row.correlation_id === traceHidden && row.operation === "search_memory",
    );
    assert.ok(unlinkedRow && hiddenRow, "两笔 search_memory 调用均必须落审计");
    expect(hiddenRow.summary).toBe(unlinkedRow.summary);
    expect(hiddenRow.summary).toContain(`token=${tokenId}`);
    expect(JSON.stringify(hiddenRow)).not.toContain(hiddenConcept.concept.id);
    expect(JSON.stringify(hiddenRow)).not.toContain("memadvprobe 开放目录故障恢复记录");
  });

  it("13. v3.16 W3 0 知识域纯目录原段命名令牌对抗：概念门恒返 0 概念、已开放目录原段与 search_memory 正常命中、未开放/排除目录零泄露、吊销即 401", async () => {
    const world = await buildMcpAdversarialWorld();
    const created = McpTokenCreatedResponseSchema.parse(
      await callApi(world.app, "POST", API_PATHS.MCP_TOKENS, {
        name: "0 域纯目录对抗令牌",
        scoped_domain_ids: [],
      }),
    );
    expect(created.info.scoped_domain_ids).toEqual([]);
    const token = created.token;
    const tokenId = created.info.token_id;
    await initializeMcp(world, token);

    writeNote(
      world.vaultDir,
      "open/zero-domain-ok.md",
      ["# Zero Domain Open", "", "zerodomadv 已开放目录原段可正常命中。", ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "closed/zero-domain-closed.md",
      ["# Zero Domain Closed", "", "zerodomadv 未开放目录严禁泄露。", ""].join("\n"),
    );
    writeNote(
      world.vaultDir,
      "open/secret/zero-domain-excluded.md",
      ["# Zero Domain Excluded", "", "zerodomadv 排除目录严禁泄露。", ""].join("\n"),
    );
    await callApi(world.app, "POST", API_PATHS.LIBRARY_SCAN);
    await callApi(world.app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "open/secret",
    });
    await callApi(world.app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      mcp_exposure: { allowed_domain_ids: [world.authDomainId] },
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    // 1) 概念门恒返 0 概念（readiness 0 域 0 概念、search_concepts 0 条、get_concept 同形 NOT_FOUND）
    const readiness = (await callTool(world, token, "check_readiness", {})) as {
      authorized_domains_count: number;
      authorized_concepts_count: number;
    };
    expect(readiness.authorized_domains_count).toBe(0);
    expect(readiness.authorized_concepts_count).toBe(0);

    const concepts = (await callTool(world, token, "search_concepts", {
      query: "引擎",
      limit: 10,
    })) as { total: number; concepts: unknown[] };
    expect(concepts.total).toBe(0);
    expect(concepts.concepts).toEqual([]);

    const missingConcept = (await callTool(world, token, "get_concept", {
      concept_id: world.conceptAId,
    })) as { status: string };
    expect(missingConcept.status).toBe("NOT_FOUND");

    // 2) 原段与 search_memory 正常命中已开放目录，未开放/排除目录零泄露
    const passages = (await callTool(world, token, "search_passages", {
      query: "zerodomadv",
      limit: 10,
    })) as { items: Array<{ relative_path: string }> };
    expect(passages.items.length).toBeGreaterThanOrEqual(1);
    expect(passages.items.every((p) => p.relative_path.startsWith("open/"))).toBe(true);
    expect(JSON.stringify(passages)).not.toContain("zero-domain-closed");
    expect(JSON.stringify(passages)).not.toContain("zero-domain-excluded");

    const memory = McpSearchMemoryOutputSchema.parse(
      await callTool(world, token, "search_memory", {
        query: "zerodomadv",
        limit: 10,
        correlation_id: "corr-v316-adv-zero-domain",
      }),
    );
    expect(memory.items.length).toBeGreaterThanOrEqual(1);
    expect(memory.items.every((item) => item.recall_route === "passage")).toBe(true);
    expect(
      memory.items.every((item) => item.concept_id === null && item.concept_name === null),
    ).toBe(true);
    expect(memory.items.every((item) => item.relative_path.startsWith("open/"))).toBe(true);
    expect(JSON.stringify(memory)).not.toContain("zero-domain-closed");
    expect(JSON.stringify(memory)).not.toContain("zero-domain-excluded");

    // 3) 吊销即 401
    await world.revokeToken(tokenId);
    const revoked = await postMcp(world, initializePayload(), { bearer: token });
    expect(revoked.status).toBe(401);
  });
});
