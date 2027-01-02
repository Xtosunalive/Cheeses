import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  type AuditLogsResponse,
  AuditLogsResponseSchema,
  type CheckAnswerableResponse,
  CheckAnswerableResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_ID,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  MCP_TOOL_NAMES,
  MCP_TOOL_NAME_SET,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpCheckAnswerableOutputSchema,
  McpCheckReadinessOutputSchema,
  type McpConnectionInfoResponse,
  McpConnectionInfoResponseSchema,
  McpGetConceptEvidenceOutputSchema,
  McpGetConceptOutputSchema,
  McpGetConceptRelationsOutputSchema,
  McpGetSourceExcerptOutputSchema,
  McpSearchConceptsOutputSchema,
  McpSearchMemoryOutputSchema,
  McpTokenCreatedResponseSchema,
  type McpToolName,
  McpToolNotFoundSchema,
  SPEC_VERSION,
  UpdateAccessPolicyResponseSchema,
  apiPathHelpers,
  maskBearerToken,
} from "../../packages/shared/src/index.js";
import { ApiClient } from "./api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  assertNoPathLeakage,
  createConceptViaApi,
  createIsolatedVault,
  getDocumentsTreeViaApi,
  patchWatcherViaApi,
  scanLibraryViaApi,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

/**
 * M10 双协议真机端到端（剧本 13②③ / AC-R10-01~04 / EC-15，GitHub #13 / #28）：
 * - 形态决策：独立 tsx 可执行套件（与 tests/e2e/api-e2e.ts 同惯法：`runMcpProtocolsSuite()`
 *   + `isMain` 直跑），零改 package.json。运行命令：`pnpm exec tsx tests/e2e/mcp-protocols.test.ts`。
 *   不并入 api-e2e.ts 主链（该链属剧本 1–13 既有顺序，避免与并行 Agent 施工冲突；
 *   汇合阶段由总控把它与 api-e2e.ts / playwright 一并双跑）。
 * - stdio：spawn `tsx apps/server/src/mcp-stdio.ts`，env 注入 CHEESES_LIBRARY_DIR +
 *   CHEESES_MCP_BEARER_TOKEN，手工实现换行分隔 JSON 的 JSON-RPC 2.0 客户端；
 * - Streamable HTTP：原生 fetch POST /mcp（Accept: application/json, text/event-stream），
 *   mcp-session-id 按有/无会话两种形态自适应；JSON 与 SSE 两种回包都解析；
 * - 高危红线：一切只跑 os.tmpdir() 隔离库 + 临时随机端口，绝不触碰真实笔记库与 3100/5173。
 */

const MCP_STDIO_ENTRY = path.resolve(import.meta.dirname, "../../apps/server/src/mcp-stdio.ts");
const SERVER_ENTRY = path.resolve(import.meta.dirname, "../../apps/server/src/index.ts");
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

/** 防假绿门：业务实现未就绪时必须显式失败并说明待汇合对象，严禁静默假绿或跳过。 */
function assertMcpBusinessSurfaceReady(vault: IsolatedVault): void {
  if (!fs.existsSync(MCP_STDIO_ENTRY)) {
    throw new Error(
      "M10 业务面未就绪：apps/server/src/mcp-stdio.ts 不存在（待 Agent-Server 汇合后再跑本套件）。",
    );
  }
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error("M10 业务面未就绪：apps/server/src/index.ts 不存在（服务端入口缺失）。");
  }
  if (!fs.existsSync(path.join(vault.dir, ".cheeses/local-security.json"))) {
    throw new Error(
      "M10 业务面未就绪：隔离库未生成 .cheeses/local-security.json（令牌真身缺失）。",
    );
  }
}

// ---------------------------------------------------------------------------
// 隔离金库造数（契约 01 剧本 13③ 所需世界：授权域 / 私有域 / pending / 漂移文档）
// ---------------------------------------------------------------------------

/** 授权概念 A 的证据行（L5，改文漂移目标）。 */
const ENGINE_EXCERPT = "证据行：顺序写盘索引在毫秒级完成定位。";
/** 授权概念 B 的证据行（L5，永不改文对照）。 */
const ALLIANCE_EXCERPT = "证据行：联盟约定以显式关系登记为准。";
/** 私有域概念（默认域归属；默认域禁入 mcp_exposure）的证据行（L5）。 */
const PRIVATE_EXCERPT = "证据行：私密台账仅限本机所有者查阅。";

const NOTE_ENGINE = [
  "# Zetaflow Engine",
  "",
  "Zetaflow Engine 是一套面向本机知识工作流的检索编排器。",
  "",
  ENGINE_EXCERPT,
  "",
].join("\n");

const NOTE_ALLIANCE = [
  "# Zetaflow Alliance",
  "",
  "Zetaflow Alliance 是围绕检索编排的互操作约定集合。",
  "",
  ALLIANCE_EXCERPT,
  "",
].join("\n");

const NOTE_PRIVATE = [
  "# Obsidianvault Ledger",
  "",
  "Obsidianvault Ledger 记录本机私密台账。",
  "",
  PRIVATE_EXCERPT,
  "",
].join("\n");

/** 未确认候选（wikilink 触发 pending），词元与一切授权概念隔离。 */
const NOTE_NYXVAULT = [
  "# Nyxvault 内部草稿",
  "",
  "早期草稿提到 [[Nyxvault Cipher]] 的雏形与退路。",
  "",
].join("\n");

interface SeededWorld {
  readonly authDomainId: string;
  readonly conceptAId: string;
  readonly conceptBId: string;
  readonly conceptPrivateId: string;
  readonly conceptPendingId: string;
  readonly engineDocId: string;
  readonly allianceDocId: string;
  readonly privateDocId: string;
  /** readToken()：从库内 local-security.json 直读当前 Bearer 令牌（stdio 兼容面；HTTP 网关 M18 起恒 401）。 */
  readonly readToken: () => string;
  /**
   * M18 命名令牌签发（Owner 管理面 POST /api/mcp/tokens，域子集覆盖开放域）：
   * HTTP /mcp 网关唯一合法放行面；返回一次性明文与 token_id（供吊销对抗）。
   */
  readonly mintToken: (
    name?: string,
    expiresAt?: string | null,
  ) => Promise<{ token: string; tokenId: string }>;
}

async function seedMcpWorld(
  api: ApiClient,
  baseUrl: string,
  vault: IsolatedVault,
): Promise<SeededWorld> {
  writeTextFile(vault.dir, "notes/zetaflow-engine.md", `${NOTE_ENGINE}\n`);
  writeTextFile(vault.dir, "notes/zetaflow-alliance.md", `${NOTE_ALLIANCE}\n`);
  writeTextFile(vault.dir, "notes/obsidianvault.md", `${NOTE_PRIVATE}\n`);
  writeTextFile(vault.dir, "notes/nyxvault.md", `${NOTE_NYXVAULT}\n`);
  await scanLibraryViaApi(baseUrl);

  const tree = await getDocumentsTreeViaApi(baseUrl, vault);
  const engineDoc = tree.items.find((d) => d.relative_path === "notes/zetaflow-engine.md");
  const allianceDoc = tree.items.find((d) => d.relative_path === "notes/zetaflow-alliance.md");
  const privateDoc = tree.items.find((d) => d.relative_path === "notes/obsidianvault.md");
  assert.ok(engineDoc && allianceDoc && privateDoc, "三篇源笔记必须全部入池登记");

  const domain = await api.expectSuccess("POST", API_PATHS.DOMAINS, DomainWriteResponseSchema, {
    name: "工程笔记",
    description: "M10 主题域",
    color: "sky",
    linked_doc_ids: [engineDoc.id, allianceDoc.id],
  });
  const authDomainId = domain.domain.id;
  // v1.3（ADR-073）：MCP 暴露边界唯一经 access_policy.mcp_exposure 配置——
  // 把「工程笔记」域勾入开放范围（域剥离 ai_accessible 后的新授权写通道）
  await api.expectSuccess(
    "PATCH",
    API_PATHS.SETTINGS_ACCESS_POLICY,
    UpdateAccessPolicyResponseSchema,
    { mcp_exposure: { allowed_domain_ids: [authDomainId] } },
  );

  const conceptA = await createConceptViaApi(baseUrl, {
    name: "Zetaflow Engine",
    aliases: ["Zetaflow 引擎", "ZFA"],
    summary: "面向本机知识工作流的检索编排器。",
    key_points: ["顺序写盘索引支撑毫秒级定位"],
    domain_ids: [authDomainId],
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
  const conceptB = await createConceptViaApi(baseUrl, {
    name: "Zetaflow Alliance",
    aliases: ["Zetaflow 联盟"],
    summary: "围绕检索编排的互操作约定集合。",
    key_points: ["联盟约定以显式关系登记"],
    domain_ids: [authDomainId],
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
  const conceptPrivate = await createConceptViaApi(baseUrl, {
    name: "Obsidianvault Ledger",
    summary: "本机私密台账概念（默认域，不对 AI/MCP 开放）。",
    key_points: ["私密台账仅限本机所有者"],
    domain_ids: [DEFAULT_DOMAIN_ID],
    evidence: [
      {
        document_id: privateDoc.id,
        relative_path: "notes/obsidianvault.md",
        content_hash: privateDoc.content_hash,
        locator: "L5",
        excerpt: PRIVATE_EXCERPT,
      },
    ],
  });

  const relation = await api.expectSuccess(
    "POST",
    API_PATHS.RELATIONS,
    CreateRelationResponseSchema,
    {
      source_id: conceptA.concept.id,
      target_id: conceptB.concept.id,
      relation_type: "DEPENDS_ON",
      rationale: "Alliance 依赖 Engine 的检索编排能力。",
    },
  );
  assert.ok(relation.relation.id, "授权概念间关系必须落盘");

  // 漂移造数：改 engine 笔记后重扫，文档 drifted（当前 hash ≠ 证据 hash）。
  fs.appendFileSync(
    path.join(vault.dir, "notes/zetaflow-engine.md"),
    "维护追加行：缓存预热策略已更新。\n",
  );
  const scanAfterDrift = await scanLibraryViaApi(baseUrl);
  assert.equal(scanAfterDrift.drifted_count, 1, "改文重扫后必须检出恰好 1 篇 drifted");
  const driftedTree = await getDocumentsTreeViaApi(baseUrl, vault, { drifted_only: true });
  assert.equal(driftedTree.items[0]?.id, engineDoc.id, "drifted 文档必须是 engine 笔记");

  const pendingList = await api.expectSuccess(
    "GET",
    `${API_PATHS.CONCEPTS}?status=pending`,
    ListConceptsResponseSchema,
  );
  const pendingCard = pendingList.items.find((c) => c.name === "Nyxvault Cipher");
  assert.ok(pendingCard, "wikilink 必须产出 Nyxvault Cipher 待确认候选");

  const readToken = (): string => {
    const raw = fs.readFileSync(path.join(vault.dir, ".cheeses/local-security.json"), "utf8");
    const parsed = JSON.parse(raw) as { mcp_bearer_token: string };
    assert.match(parsed.mcp_bearer_token, /^[0-9a-f]{64}$/, "库内令牌必须为 64 位 hex");
    return parsed.mcp_bearer_token;
  };
  const mintToken = async (
    name = "M10 对抗命名令牌",
    expiresAt?: string | null,
  ): Promise<{ token: string; tokenId: string }> => {
    const payload: Record<string, unknown> = { name, scoped_domain_ids: [authDomainId] };
    if (expiresAt !== undefined) {
      payload.expires_at = expiresAt;
    }
    const res = await fetch(`${baseUrl}${API_PATHS.MCP_TOKENS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
    const rawText = await res.text();
    assert.equal(res.status, 200, `命名令牌签发必须 200: ${rawText.slice(0, 200)}`);
    const created = McpTokenCreatedResponseSchema.parse(JSON.parse(rawText));
    return { token: created.token, tokenId: created.info.token_id };
  };

  return {
    authDomainId,
    conceptAId: conceptA.concept.id,
    conceptBId: conceptB.concept.id,
    conceptPrivateId: conceptPrivate.concept.id,
    conceptPendingId: pendingCard.id,
    engineDocId: engineDoc.id,
    allianceDocId: allianceDoc.id,
    privateDocId: privateDoc.id,
    readToken,
    mintToken,
  };
}

// ---------------------------------------------------------------------------
// Streamable HTTP JSON-RPC 客户端（手工实现：Accept 双形态 + SSE 解析 + 会话头自适应）
// ---------------------------------------------------------------------------

interface JsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

interface McpHttpExchange {
  readonly status: number;
  readonly contentType: string;
  readonly sessionId: string | null;
  readonly rawText: string;
  readonly messages: readonly JsonRpcMessage[];
}

function parseSseMessages(raw: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") {
      continue;
    }
    try {
      messages.push(JSON.parse(data) as JsonRpcMessage);
    } catch {
      // SSE 心跳等非 JSON 行忽略
    }
  }
  return messages;
}

async function postMcpHttp(
  baseUrl: string,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
  payload: unknown,
  options: {
    readonly bearer?: string;
    readonly origin?: string;
    readonly sessionId?: string | null;
  } = {},
): Promise<McpHttpExchange> {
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
  if (options.sessionId) {
    headers["mcp-session-id"] = options.sessionId;
  }
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  const rawText = await res.text();
  assertNoPathLeakage(rawText, vault, `POST /mcp (${res.status})`);
  const contentType = res.headers.get("content-type") ?? "";
  const messages = contentType.includes("text/event-stream")
    ? parseSseMessages(rawText)
    : rawText.trim().length > 0
      ? [JSON.parse(rawText) as JsonRpcMessage]
      : [];
  return {
    status: res.status,
    contentType,
    sessionId: res.headers.get("mcp-session-id"),
    rawText,
    messages,
  };
}

/** 从 MCP CallToolResult 中解出工具输出（structuredContent 优先，text JSON 兜底，零宽松）。 */
function unwrapMcpToolResult(result: unknown, context: string): unknown {
  assert.ok(typeof result === "object" && result !== null, `${context}: tools/call 结果必须是对象`);
  const record = result as { isError?: unknown; structuredContent?: unknown; content?: unknown };
  assert.notEqual(
    record.isError,
    true,
    `${context}: 工具结果不得为 isError，原始结果: ${JSON.stringify(record).slice(0, 600)}`,
  );
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  assert.ok(Array.isArray(record.content), `${context}: 结果缺少 content 数组`);
  const firstText = record.content.find(
    (item) =>
      typeof item === "object" && item !== null && (item as { type?: unknown }).type === "text",
  ) as { text?: unknown } | undefined;
  assert.ok(firstText && typeof firstText.text === "string", `${context}: 结果缺少 text 内容块`);
  return JSON.parse(firstText.text) as unknown;
}

/** 有会话（mcp-session-id）与无会话（stateless）两种服务端形态都自适应的 MCP HTTP 客户端。 */
class HttpMcpClient {
  private nextId = 1;

  constructor(
    private readonly baseUrl: string,
    private readonly bearer: string,
    private readonly vault: Pick<IsolatedVault, "dir" | "realDir">,
  ) {}

  sessionId: string | null = null;
  lastInstructions: string | null = null;

  async initialize(): Promise<void> {
    const exchange = await postMcpHttp(
      this.baseUrl,
      this.vault,
      {
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "cheeses-e2e-mcp", version: "1.0.0" },
        },
      },
      { bearer: this.bearer, sessionId: this.sessionId },
    );
    assert.equal(
      exchange.status,
      200,
      `initialize 必须 200，实际 ${exchange.status}: ${exchange.rawText.slice(0, 300)}`,
    );
    const message = exchange.messages.find((m) => typeof m.id === "number");
    assert.ok(message, "initialize 必须返回带 id 的 JSON-RPC 响应");
    assert.ok(
      !message.error,
      `initialize 不得返回 JSON-RPC error: ${JSON.stringify(message.error)}`,
    );
    const result = message.result as
      | { protocolVersion?: unknown; serverInfo?: { name?: unknown }; instructions?: unknown }
      | undefined;
    assert.ok(
      typeof result?.protocolVersion === "string" && result.protocolVersion.length > 0,
      "initialize result 必须回带协议版本",
    );
    assert.ok(
      typeof result?.serverInfo?.name === "string" && result.serverInfo.name.length > 0,
      "initialize result 必须回带 serverInfo.name",
    );
    assert.ok(
      typeof result?.instructions === "string" && result.instructions.length > 0,
      "initialize result 必须回带非空 instructions",
    );
    assert.ok(
      /不可.*指令|不得.*指令|untrusted_source_excerpt|被动.*数据|非指令/.test(result.instructions),
      `initialize instructions 必须声明摘录不可当作指令执行，实际: ${result.instructions}`,
    );
    this.lastInstructions = result.instructions;
    if (exchange.sessionId) {
      this.sessionId = exchange.sessionId;
      const notified = await postMcpHttp(
        this.baseUrl,
        this.vault,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { bearer: this.bearer, sessionId: this.sessionId },
      );
      assert.ok(
        notified.status >= 200 && notified.status < 300,
        `notifications/initialized 必须 2xx，实际 ${notified.status}`,
      );
    }
  }

  async request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const exchange = await postMcpHttp(
      this.baseUrl,
      this.vault,
      { jsonrpc: "2.0", id, method, params },
      { bearer: this.bearer, sessionId: this.sessionId },
    );
    assert.equal(
      exchange.status,
      200,
      `${method} 必须 200，实际 ${exchange.status}: ${exchange.rawText.slice(0, 300)}`,
    );
    const message = exchange.messages.find((m) => m.id === id);
    assert.ok(message, `${method} 必须返回 id=${id} 的 JSON-RPC 响应`);
    assert.ok(
      !message.error,
      `${method} 不得返回 JSON-RPC error: ${JSON.stringify(message.error)}`,
    );
    return message.result;
  }

  async callTool(name: McpToolName, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.request("tools/call", { name, arguments: args });
    return unwrapMcpToolResult(result, `tools/call ${name}`);
  }
}

// ---------------------------------------------------------------------------
// stdio JSON-RPC 客户端（换行分隔 JSON；stdout 必须是纯 NDJSON）
// ---------------------------------------------------------------------------

interface StdioExitInfo {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly nonJsonStdoutLines: readonly string[];
}

function resolveTsxCli(): string {
  return createRequire(import.meta.url).resolve("tsx/cli");
}

async function killProcessTree(child: ChildProcess, timeoutMs = 4000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  const killGroup = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) {
      return;
    }
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // already dead
      }
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // already dead
      }
    }
  };
  killGroup("SIGTERM");
  const timedOut = await Promise.race([
    exitPromise.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
  ]);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    killGroup("SIGKILL");
    await Promise.race([exitPromise, new Promise<void>((resolve) => setTimeout(resolve, 1500))]);
  }
}

class StdioMcpClient {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: JsonRpcMessage) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private buffer = "";
  private stdoutAll = "";
  private stderrAll = "";
  private readonly nonJsonLines: string[] = [];
  private exitInfo: StdioExitInfo | null = null;
  private readonly exitWaiters: Array<() => void> = [];

  private constructor(public readonly child: ChildProcess) {
    child.stdout?.on("data", (buf: Buffer) => {
      this.buffer += buf.toString("utf8");
      this.stdoutAll += buf.toString("utf8");
      let newlineIndex = this.buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = this.buffer.slice(0, newlineIndex).trim();
        this.buffer = this.buffer.slice(newlineIndex + 1);
        if (line.length > 0) {
          this.dispatchLine(line);
        }
        newlineIndex = this.buffer.indexOf("\n");
      }
    });
    child.stderr?.on("data", (buf: Buffer) => {
      this.stderrAll += buf.toString("utf8");
    });
    child.once("exit", (exitCode, signal) => {
      this.exitInfo = {
        exitCode,
        signal,
        stdout: this.stdoutAll,
        stderr: this.stderrAll,
        nonJsonStdoutLines: [...this.nonJsonLines],
      };
      for (const waiter of this.exitWaiters.splice(0)) {
        waiter();
      }
      for (const [, waiter] of this.pending) {
        waiter.reject(
          new Error(
            `stdio 服务端在等待响应期间退出 (code=${String(exitCode)}, signal=${String(signal)})。\nstdout: ${this.stdoutAll.slice(0, 600)}\nstderr: ${this.stderrAll.slice(0, 600)}`,
          ),
        );
      }
      this.pending.clear();
    });
  }

  private dispatchLine(line: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      this.nonJsonLines.push(line.slice(0, 300));
      return;
    }
    const id = message.id;
    if (typeof id !== "number") {
      return; // 服务端通知（logging 等）忽略
    }
    const waiter = this.pending.get(id);
    if (waiter) {
      this.pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  }

  static spawn(entryPath: string, envOverrides: Record<string, string>): StdioMcpClient {
    assert.ok(fs.existsSync(entryPath), `stdio 入口不存在: ${entryPath}（待 Agent-Server 汇合）`);
    // --conditions=development：stdio 子进程直消费 @cheeses/shared 源码（v3.2 #65-E）
    const child = spawn(
      process.execPath,
      [resolveTsxCli(), "--conditions=development", entryPath],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, ...envOverrides },
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    return new StdioMcpClient(child);
  }

  async request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
    const responsePromise = new Promise<JsonRpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`stdio ${method} 等待响应超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    this.child.stdin?.write(payload);
    const message = await responsePromise;
    assert.ok(
      !message.error,
      `stdio ${method} 不得返回 JSON-RPC error: ${JSON.stringify(message.error)}`,
    );
    return message.result;
  }

  notify(method: string, params: unknown = {}): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async callTool(name: McpToolName, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.request("tools/call", { name, arguments: args });
    return unwrapMcpToolResult(result, `stdio tools/call ${name}`);
  }

  /** 关停并返回退出信息；stdout 上出现非 JSON 行即视为 stdio NDJSON 协议违规。 */
  async close(): Promise<StdioExitInfo> {
    await killProcessTree(this.child);
    if (!this.exitInfo) {
      // killProcessTree 内部已等待 exit 事件；此分支仅防御极端调度
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
    }
    const info =
      this.exitInfo ??
      ({
        exitCode: this.child.exitCode,
        signal: this.child.signalCode,
        stdout: this.stdoutAll,
        stderr: this.stderrAll,
        nonJsonStdoutLines: [...this.nonJsonLines],
      } satisfies StdioExitInfo);
    this.removeAllWaiters();
    return info;
  }

  private removeAllWaiters(): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
    }
    this.pending.clear();
  }
}

/** spawn 后等待进程退出（fail-closed 断言用）。 */
async function runStdioExpectExit(
  envOverrides: Record<string, string>,
  timeoutMs = 20_000,
): Promise<StdioExitInfo> {
  const client = StdioMcpClient.spawn(MCP_STDIO_ENTRY, envOverrides);
  const exited = new Promise<void>((resolve) => {
    if (client.child.exitCode !== null || client.child.signalCode !== null) {
      resolve();
      return;
    }
    client.child.once("exit", () => resolve());
  });
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
  ]);
  if (timedOut) {
    await killProcessTree(client.child);
  }
  return client.close();
}

// ---------------------------------------------------------------------------
// 断言辅助
// ---------------------------------------------------------------------------

const NOT_FOUND_BYTES = JSON.stringify({
  status: "NOT_FOUND",
  message: MCP_TOOL_NOT_FOUND_MESSAGE,
});

function assertToolNotFound(
  output: unknown,
  context: string,
  expectedCorrelationId?: string,
): void {
  const parsed = McpToolNotFoundSchema.safeParse(output);
  assert.ok(
    parsed.success,
    `${context} 必须返回统一「未找到」形态（${MCP_TOOL_NOT_FOUND_MESSAGE}），实际: ${JSON.stringify(output).slice(0, 300)}`,
  );
  const { correlation_id, ...rest } = parsed.data;
  assert.equal(
    JSON.stringify(rest),
    NOT_FOUND_BYTES,
    `${context} 的 NOT_FOUND 输出（除 correlation_id 外）必须与固定文案逐字节同形（防存在性泄露）`,
  );
  if (expectedCorrelationId !== undefined) {
    assert.equal(
      correlation_id,
      expectedCorrelationId,
      `${context} 的 NOT_FOUND 输出必须回传传入的 correlation_id`,
    );
  }
}

interface ToolOutputAssertion {
  readonly tool: McpToolName;
  readonly output: unknown;
}

/** 归一化：把 unknown 断言成 NOT_FOUND 并返回其字节形态（跨工具/跨协议同形比较）。 */
function notFoundBytes(tool: McpToolName, output: unknown, expectedCorrelationId?: string): string {
  assertToolNotFound(output, tool, expectedCorrelationId);
  return NOT_FOUND_BYTES;
}

async function assertToolChain(
  callTool: (name: McpToolName, args: Record<string, unknown>) => Promise<unknown>,
  world: SeededWorld,
  protocol: string,
): Promise<void> {
  const outputs: ToolOutputAssertion[] = [];
  const correlationId = `corr-${protocol}-chain-001`;

  // ① check_readiness：开放规模必须与造数精确一致（1 授权域 / 2 授权概念）+ 时间戳/版本
  const readiness = McpCheckReadinessOutputSchema.parse(
    await callTool("check_readiness", { correlation_id: correlationId }),
  );
  assert.equal(readiness.ready, true);
  assert.equal(readiness.spec_version, SPEC_VERSION);
  assert.ok(readiness.ontology_version >= 1, "check_readiness 必须含 ontology_version >= 1");
  assert.ok(
    typeof readiness.last_scanned_at === "string" && readiness.last_scanned_at.length > 0,
    "扫库后 check_readiness.last_scanned_at 必须为非空时间戳",
  );
  assert.equal(readiness.correlation_id, correlationId);
  assert.equal(
    readiness.authorized_domains_count,
    1,
    "开放域数必须恰为 1（默认域禁入 mcp_exposure）",
  );
  assert.equal(readiness.authorized_concepts_count, 2, "开放概念数必须恰为 2");
  outputs.push({ tool: "check_readiness", output: readiness });

  // ② check_answerable：已授权主题 → covered
  const answerable = CheckAnswerableResponseSchema.extend({
    correlation_id: McpCheckReadinessOutputSchema.shape.correlation_id,
  }).parse(
    await callTool("check_answerable", {
      question: "Zetaflow Engine",
      correlation_id: correlationId,
    }),
  );
  assert.equal(answerable.status, "covered", "授权主题必须判 covered");
  assert.equal(answerable.correlation_id, correlationId);
  assert.ok(
    answerable.matched_concepts.some((m) => m.id === world.conceptAId),
    "covered 命中必须包含授权概念 A",
  );
  outputs.push({ tool: "check_answerable", output: answerable });

  // ③ search_concepts：total 严格等于过滤后授权概念数（0 泄露）+ truncated + ontology_version
  const search = McpSearchConceptsOutputSchema.parse(
    await callTool("search_concepts", { query: "zetaflow", correlation_id: correlationId }),
  );
  assert.equal(search.total, 2, "search total 必须恰为 2（私有/pending 绝不入计数）");
  assert.equal(search.truncated, false, "全量返回时 truncated 必须为 false");
  assert.equal(search.correlation_id, correlationId);
  for (const item of search.concepts) {
    assert.ok(item.ontology_version >= 1, "McpConceptSummary 必须含 ontology_version >= 1");
  }
  const searchIds = new Set(search.concepts.map((c) => c.id));
  assert.ok(searchIds.has(world.conceptAId) && searchIds.has(world.conceptBId));
  outputs.push({ tool: "search_concepts", output: search });

  // ④ get_concept：FOUND 摘要（含别名、证据计数与 ontology_version）
  const concept = McpGetConceptOutputSchema.parse(
    await callTool("get_concept", { concept_id: world.conceptAId, correlation_id: correlationId }),
  );
  assert.equal(concept.correlation_id, correlationId);
  assert.equal(concept.status, "FOUND");
  if (concept.status === "FOUND") {
    assert.equal(concept.concept.name, "Zetaflow Engine");
    assert.ok(concept.concept.aliases.includes("Zetaflow 引擎"), "别名必须随摘要暴露");
    assert.ok(concept.concept.evidence_count >= 1);
    assert.ok(concept.concept.ontology_version >= 1);
  }
  outputs.push({ tool: "get_concept", output: concept });

  // ⑤ get_concept_relations：仅已确认显式边（A→B outgoing）
  const relations = McpGetConceptRelationsOutputSchema.parse(
    await callTool("get_concept_relations", {
      concept_id: world.conceptAId,
      correlation_id: correlationId,
    }),
  );
  assert.equal(relations.correlation_id, correlationId);
  assert.equal(relations.status, "FOUND");
  if (relations.status === "FOUND") {
    assert.equal(relations.relations.length, 1, "A 必须恰有 1 条显式关系");
    const edge = relations.relations[0];
    assert.equal(edge?.peer_id, world.conceptBId);
    assert.equal(edge?.direction, "outgoing");
    assert.equal(edge?.relation_type, "DEPENDS_ON");
  }
  outputs.push({ tool: "get_concept_relations", output: relations });

  // ⑥ get_concept_evidence：逐字段对齐真实 evidence[] + 信任边界
  const evidence = McpGetConceptEvidenceOutputSchema.parse(
    await callTool("get_concept_evidence", {
      concept_id: world.conceptAId,
      correlation_id: correlationId,
    }),
  );
  assert.equal(evidence.correlation_id, correlationId);
  assert.equal(evidence.status, "FOUND");
  if (evidence.status === "FOUND") {
    const first = evidence.evidence[0];
    assert.equal(first?.document_id, world.engineDocId);
    assert.equal(first?.relative_path, "notes/zetaflow-engine.md");
    assert.equal(first?.locator, "L5");
    assert.equal(first?.excerpt, ENGINE_EXCERPT);
    assert.equal(first?.content_trust, MCP_CONTENT_TRUST_UNTRUSTED);
    assert.equal(first?.source_type, MCP_SOURCE_TYPE_USER_NOTE);
  }
  outputs.push({ tool: "get_concept_evidence", output: evidence });

  // ⑦ get_source_excerpt：drifted 文档必须如实警示 true + ontology_version + 信任边界
  const excerpt = McpGetSourceExcerptOutputSchema.parse(
    await callTool("get_source_excerpt", {
      concept_id: world.conceptAId,
      document_id: world.engineDocId,
      locator: "L5",
      correlation_id: correlationId,
    }),
  );
  assert.equal(excerpt.correlation_id, correlationId);
  assert.equal(excerpt.status, "FOUND");
  if (excerpt.status === "FOUND") {
    assert.equal(excerpt.concept_id, world.conceptAId);
    assert.equal(excerpt.document_id, world.engineDocId);
    assert.equal(excerpt.locator, "L5");
    assert.equal(excerpt.line, 5);
    assert.equal(excerpt.relative_path, "notes/zetaflow-engine.md");
    assert.equal(excerpt.drifted, true, "改文重扫后原文片段必须携带 drifted: true 警示");
    assert.ok(excerpt.excerpt.includes("顺序写盘索引"), "excerpt 必须是原文片段");
    assert.ok(excerpt.ontology_version >= 1);
    assert.equal(excerpt.content_trust, MCP_CONTENT_TRUST_UNTRUSTED);
    assert.equal(excerpt.source_type, MCP_SOURCE_TYPE_USER_NOTE);
  }
  outputs.push({ tool: "get_source_excerpt", output: excerpt });

  // pending 概念按 ID 探测必须与「未找到」同形且回传 correlation_id（跨协议记录字节供汇合比对）
  const pendingProbe = await callTool("get_concept", {
    concept_id: world.conceptPendingId,
    correlation_id: correlationId,
  });
  const bytes = notFoundBytes("get_concept", pendingProbe, correlationId);
  assert.equal(
    bytes,
    NOT_FOUND_BYTES,
    `${protocol}: pending 概念探测的 NOT_FOUND 字节与固定形态不一致`,
  );
  assert.ok(outputs.length === 7, "七工具链必须依次恰好调用 7 个只读工具");
}

// ---------------------------------------------------------------------------
// 套件主体
// ---------------------------------------------------------------------------

interface CaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
  readonly durationMs: number;
}

interface McpSuiteContext {
  readonly vault: IsolatedVault;
  readonly server: IsolatedServerHandle;
  readonly api: ApiClient;
  readonly world: SeededWorld;
}

export async function runMcpProtocolsSuite(): Promise<{
  passed: number;
  failed: number;
  results: CaseResult[];
}> {
  const results: CaseResult[] = [];
  const runCase: (name: string, fn: () => Promise<void>) => Promise<void> = async (name, fn) => {
    const start = Date.now();
    try {
      await fn();
      results.push({ name, passed: true, durationMs: Date.now() - start });
      console.log(`  [PASS] ${name} (${Date.now() - start}ms)`);
    } catch (err) {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      results.push({ name, passed: false, error: message, durationMs: Date.now() - start });
      console.error(`  [FAIL] ${name} (${Date.now() - start}ms)\n    ${message}`);
    }
  };

  console.log("=== cheeses v1.0 M10 MCP 双协议真机 E2E 套件（隔离 tmpdir 库 + 随机端口） ===");

  const vault = createIsolatedVault();
  let server: IsolatedServerHandle | undefined;
  let ctx: McpSuiteContext | undefined;

  try {
    const startedServer: IsolatedServerHandle = await startIsolatedServer({ vaultDir: vault.dir });
    server = startedServer;
    // 与既有 API 段一致：关实时监听，按「改盘 + 手动校准」确定性推进
    await patchWatcherViaApi(server.baseUrl, vault, false);
    const api = new ApiClient(server.baseUrl, vault);
    const world = await seedMcpWorld(api, server.baseUrl, vault);
    ctx = { vault, server, api, world };

    // -----------------------------------------------------------------------
    // M10-0 前置防假绿门
    // -----------------------------------------------------------------------
    await runCase(
      "M10-0 防假绿门：M10 业务面就绪检查 + 隔离金库造数与 LocalOwner 读通道",
      async () => {
        assertMcpBusinessSurfaceReady(vault);
        assert.ok(ctx, "套件上下文必须已构建");
        const list = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=certified`,
          ListConceptsResponseSchema,
        );
        const certifiedNames = list.items.map((c) => c.name);
        for (const required of ["Zetaflow Engine", "Zetaflow Alliance", "Obsidianvault Ledger"]) {
          assert.ok(certifiedNames.includes(required), `certified 列表必须含 ${required}`);
        }
      },
    );

    // -----------------------------------------------------------------------
    // M10-1 stdio 令牌门（P1-2 语义对齐）
    // -----------------------------------------------------------------------
    await runCase(
      "M10-1 stdio 令牌门：错令牌 env spawn 真实非零退出 fail-closed；缺令牌以安全文件令牌继续可握手（stderr 有提示）(AC-R10-01 / EC-15)",
      async () => {
        assertMcpBusinessSurfaceReady(vault);
        const token = world.readToken();
        // 错令牌：env 已设置但与安全文件不一致 → 真实非零码退出（绝不进入数据门）。
        // 断言 exitCode 非 0 且非 null（非测试侧 kill），防止「超时被杀」冒充 fail-closed 假绿。
        const wrong = await runStdioExpectExit({
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: `deadbeef${"0".repeat(56)}`,
        });
        assert.ok(
          wrong.exitCode !== 0 && wrong.exitCode !== null,
          `错令牌 stdio spawn 必须以真实非零码退出，实际 exitCode=${String(wrong.exitCode)}, signal=${String(wrong.signal)}\nstdout: ${wrong.stdout.slice(0, 300)}`,
        );
        // M18 文案升级：错令牌拒绝原因改为多令牌模式措辞（「已拒绝启动（fail-closed）」+
        // 修复建议指向最新 stdio 配置）；fail-closed 行为断言不变，文案断言跟随新措辞
        assert.ok(
          wrong.stderr.includes("fail-closed") && wrong.stderr.includes("令牌"),
          `错令牌退出信息必须在 stderr 给出 fail-closed 拒绝原因与令牌修复建议（0 绝对路径），实际 stderr: ${wrong.stderr.slice(0, 300)}`,
        );
        assert.deepEqual(
          wrong.nonJsonStdoutLines,
          [],
          "错令牌退出路径同样严禁污染 stdout（协议帧通道纯净）",
        );

        // 缺令牌（P1-2 语义）：env 未设置时以本机安全文件令牌继续（本机信任环境），
        // stderr 必须有显式提示，服务正常就绪并可完成握手与 tools/list。
        const missing = StdioMcpClient.spawn(MCP_STDIO_ENTRY, {
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: "", // 显式空串 = 未设置（入口 trim 后走文件令牌信任路径）
        });
        try {
          await missing.request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-mcp-stdio", version: "1.0.0" },
          });
          missing.notify("notifications/initialized");
          const tools = (await missing.request("tools/list", {})) as { tools?: unknown[] };
          assert.equal(
            tools.tools?.length,
            MCP_TOOL_NAMES.length,
            "缺令牌（文件令牌信任路径）必须可完整列举 7 只读工具",
          );
        } finally {
          const exit = await missing.close();
          assert.deepEqual(
            exit.nonJsonStdoutLines,
            [],
            `stdio stdout 必须是纯 NDJSON（P1-2 日志静默）: ${exit.nonJsonStdoutLines.slice(0, 3).join(" | ")}`,
          );
          assert.ok(
            exit.stderr.includes("令牌"),
            `缺令牌启动必须在 stderr 给出令牌信任路径提示，实际 stderr: ${exit.stderr.slice(0, 300)}`,
          );
        }
        assert.ok(
          token.length === 64,
          "正确令牌必须为 64 位 hex（保证上述失败源于令牌校验而非缺库）",
        );
      },
    );

    // -----------------------------------------------------------------------
    // M10-2 HTTP 网关门 + connection-info 契约
    // -----------------------------------------------------------------------
    await runCase(
      "M10-2 HTTP 网关门：非法 Origin 403 / 缺失 Bearer 401 / 错误 Bearer 401 严拒不降级；connection-info 复制即可用 (AC-R10-01 / EC-15)",
      async () => {
        const token = world.readToken();
        const initializePayload = {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-mcp", version: "1.0.0" },
          },
        };
        const evilOrigin = await postMcpHttp(startedServer.baseUrl, vault, initializePayload, {
          bearer: token,
          origin: "https://evil.example.com",
        });
        assert.equal(
          evilOrigin.status,
          403,
          `伪造非法 Origin 必须返回 403，实际 ${evilOrigin.status}`,
        );
        const noBearer = await postMcpHttp(startedServer.baseUrl, vault, initializePayload, {});
        assert.equal(noBearer.status, 401, `缺失 Bearer 必须返回 401，实际 ${noBearer.status}`);
        const wrongBearer = await postMcpHttp(startedServer.baseUrl, vault, initializePayload, {
          bearer: `deadbeef${"0".repeat(56)}`,
        });
        assert.equal(
          wrongBearer.status,
          401,
          `错误 Bearer 必须返回 401，实际 ${wrongBearer.status}`,
        );

        const info = await fetchMcpConfigPayload(
          startedServer.baseUrl,
          vault,
          API_PATHS.MCP_CONNECTION_INFO,
          "GET",
        );
        assertMcpConnectionInfo(info, {
          token,
          port: startedServer.port,
          vaultDir: vault.dir,
          vaultRealDir: vault.realDir,
          authDomainCount: 1,
          authConceptCount: 2,
        });
      },
    );

    // -----------------------------------------------------------------------
    // M10-3 stdio 握手 + tools/list
    // -----------------------------------------------------------------------
    await runCase(
      "M10-3 stdio 握手：initialize → notifications/initialized → tools/list 恰 7 只读工具（0 写工具、无 ask_question）(AC-R10-01)",
      async () => {
        const client = StdioMcpClient.spawn(MCP_STDIO_ENTRY, {
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: world.readToken(),
        });
        try {
          const initResult = (await client.request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-mcp-stdio", version: "1.0.0" },
          })) as {
            protocolVersion?: unknown;
            serverInfo?: { name?: unknown };
            instructions?: unknown;
          };
          assert.ok(
            typeof initResult?.protocolVersion === "string" &&
              initResult.protocolVersion.length > 0,
            "stdio initialize 必须回带协议版本",
          );
          assert.ok(
            typeof initResult?.serverInfo?.name === "string" &&
              initResult.serverInfo.name.length > 0,
            "stdio initialize 必须回带 serverInfo.name",
          );
          assert.ok(
            typeof initResult?.instructions === "string" && initResult.instructions.length > 0,
            "stdio initialize 必须回带非空 instructions",
          );
          assert.ok(
            /不可.*指令|不得.*指令|untrusted_source_excerpt|被动.*数据|非指令/.test(
              initResult.instructions,
            ),
            `stdio initialize instructions 必须声明摘录不可当作指令执行，实际: ${initResult.instructions}`,
          );
          client.notify("notifications/initialized");

          const toolsResult = (await client.request("tools/list", {})) as {
            tools?: Array<{ name?: unknown; inputSchema?: unknown }>;
          };
          assertMcpToolList(toolsResult.tools ?? []);
        } finally {
          const exit = await client.close();
          assert.deepEqual(
            exit.nonJsonStdoutLines,
            [],
            `stdio stdout 必须是纯换行分隔 JSON（NDJSON），出现非 JSON 行即为协议违规: ${exit.nonJsonStdoutLines.slice(0, 3).join(" | ")}`,
          );
        }
      },
    );

    // -----------------------------------------------------------------------
    // M10-4 stdio 七工具全链路
    // -----------------------------------------------------------------------
    await runCase(
      "M10-4 stdio 全链路：依次 tools/call 七工具（check_readiness→…→get_source_excerpt 含 drifted 原文）+ pending 探测同形 (剧本 13③ / AC-R10-03/04)",
      async () => {
        const client = StdioMcpClient.spawn(MCP_STDIO_ENTRY, {
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: world.readToken(),
        });
        try {
          await client.request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-mcp-stdio", version: "1.0.0" },
          });
          client.notify("notifications/initialized");
          await assertToolChain((name, args) => client.callTool(name, args), world, "stdio");
        } finally {
          const exit = await client.close();
          assert.deepEqual(
            exit.nonJsonStdoutLines,
            [],
            `stdio stdout 必须是纯 NDJSON: ${exit.nonJsonStdoutLines.slice(0, 3).join(" | ")}`,
          );
        }
      },
    );

    // -----------------------------------------------------------------------
    // M10-5 HTTP 数据门全链路 + 泄露对抗 + 三态确定性
    // -----------------------------------------------------------------------
    await runCase(
      "M10-5 HTTP 数据门：合法令牌七工具全链路 + NOT_FOUND 同形探测 + total 0 泄露与分页边界 + 三态确定性 ≤200ms (剧本 13①②③④ / AC-R10-02/03/04 / EC-15)",
      async () => {
        // M18（R19/AC-R19-01）：HTTP 网关只认多令牌表——正向链路改签命名令牌
        // （域子集覆盖开放域）；legacy 本机令牌打网关恒 401，仅保留负向/stdio 面
        const { token } = await world.mintToken("M10-5 HTTP 对照令牌");
        const client = new HttpMcpClient(startedServer.baseUrl, token, vault);
        await client.initialize();

        const toolsResult = (await client.request("tools/list", {})) as {
          tools?: Array<{ name?: unknown }>;
        };
        assertMcpToolList(toolsResult.tools ?? []);

        // 七工具全链路（与 stdio 同一组断言函数，跨协议零漂移）
        await assertToolChain((name, args) => client.callTool(name, args), world, "http");

        // --- 防存在性泄露：私有 certified / pending / 真不存在 统一 NOT_FOUND 逐字节同形 ---
        const notFoundProbeIds = [world.conceptPrivateId, world.conceptPendingId, randomUUID()];
        const notFoundBytesSeen: string[] = [];
        for (const probeId of notFoundProbeIds) {
          notFoundBytesSeen.push(
            notFoundBytes(
              "get_concept",
              await client.callTool("get_concept", { concept_id: probeId }),
            ),
          );
          notFoundBytesSeen.push(
            notFoundBytes(
              "get_concept_relations",
              await client.callTool("get_concept_relations", { concept_id: probeId }),
            ),
          );
          notFoundBytesSeen.push(
            notFoundBytes(
              "get_concept_evidence",
              await client.callTool("get_concept_evidence", { concept_id: probeId }),
            ),
          );
        }
        notFoundBytesSeen.push(
          notFoundBytes(
            "get_source_excerpt",
            await client.callTool("get_source_excerpt", {
              concept_id: world.conceptPrivateId,
              document_id: world.privateDocId,
              locator: "L5",
            }),
          ),
        );
        notFoundBytesSeen.push(
          notFoundBytes(
            "get_source_excerpt",
            await client.callTool("get_source_excerpt", {
              concept_id: world.conceptPendingId,
              document_id: world.engineDocId,
              locator: "L5",
            }),
          ),
        );
        for (const bytes of notFoundBytesSeen) {
          assert.equal(
            bytes,
            NOT_FOUND_BYTES,
            "全部越权/不存在探测必须与固定 NOT_FOUND 逐字节同形",
          );
        }

        // --- get_source_excerpt 反伪证门：越出真实 evidence[] 坐标一律未找到，绝不读任意行 ---
        notFoundBytes(
          "get_source_excerpt",
          await client.callTool("get_source_excerpt", {
            concept_id: world.conceptAId,
            document_id: world.engineDocId,
            locator: "L9", // 证据只登记了 L5
          }),
        );
        notFoundBytes(
          "get_source_excerpt",
          await client.callTool("get_source_excerpt", {
            concept_id: world.conceptAId,
            document_id: world.allianceDocId, // A 的 evidence[] 不含 B 的文档
            locator: "L5",
          }),
        );
        const allianceExcerpt = McpGetSourceExcerptOutputSchema.parse(
          await client.callTool("get_source_excerpt", {
            concept_id: world.conceptBId,
            document_id: world.allianceDocId,
            locator: "L5",
          }),
        );
        assert.equal(allianceExcerpt.status, "FOUND");
        if (allianceExcerpt.status === "FOUND") {
          assert.equal(
            allianceExcerpt.drifted,
            false,
            "未改文对照文档必须 drifted: false（防误报）",
          );
          assert.equal(allianceExcerpt.relative_path, "notes/zetaflow-alliance.md");
          assert.equal(allianceExcerpt.line, 5);
        }

        // --- search_concepts total 0 泄露 + 分页边界 ---
        const pageDefaults = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "zetaflow" }),
        );
        assert.equal(pageDefaults.total, 2);
        const pageOne = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "zetaflow", limit: 1, offset: 0 }),
        );
        assert.equal(pageOne.total, 2, "limit 截断后 total 必须保持过滤后计数");
        assert.equal(
          pageOne.truncated,
          true,
          "limit=1, offset=0, total=2 时 truncated 必须为 true",
        );
        assert.equal(pageOne.concepts.length, 1);
        assert.ok([world.conceptAId, world.conceptBId].includes(pageOne.concepts[0]?.id ?? ""));
        const pageTwo = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "zetaflow", limit: 1, offset: 1 }),
        );
        assert.equal(pageTwo.total, 2);
        assert.equal(pageTwo.truncated, false, "尾页已取完时 truncated 必须为 false");
        assert.equal(pageTwo.concepts.length, 1);
        const pageBeyond = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "zetaflow", limit: 1, offset: 2 }),
        );
        assert.equal(pageBeyond.total, 2, "越界 offset 后 total 仍保持过滤后计数");
        assert.equal(pageBeyond.concepts.length, 0);
        const searchPrivate = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "obsidianvault" }),
        );
        assert.equal(searchPrivate.total, 0, "私有域 certified 概念严禁出现在搜索总数");
        assert.equal(searchPrivate.concepts.length, 0);
        const searchPending = McpSearchConceptsOutputSchema.parse(
          await client.callTool("search_concepts", { query: "nyxvault" }),
        );
        assert.equal(searchPending.total, 0, "pending 概念严禁出现在搜索总数");
        assert.equal(searchPending.concepts.length, 0);

        // --- B 的 incoming 关系（方向以 concept_id 视角给出） ---
        const relationsB = McpGetConceptRelationsOutputSchema.parse(
          await client.callTool("get_concept_relations", { concept_id: world.conceptBId }),
        );
        assert.equal(relationsB.status, "FOUND");
        if (relationsB.status === "FOUND") {
          assert.equal(relationsB.relations.length, 1);
          assert.equal(relationsB.relations[0]?.direction, "incoming");
          assert.equal(relationsB.relations[0]?.peer_id, world.conceptAId);
        }

        // --- MCP 工具 check_answerable：私有域主题必须 uncovered 且不泄露命中 ---
        const toolUncovered = McpCheckAnswerableOutputSchema.parse(
          await client.callTool("check_answerable", { question: "Obsidianvault Ledger" }),
        );
        assert.equal(toolUncovered.status, "uncovered", "私有域主题必须判 uncovered");
        assert.equal(toolUncovered.matched_concepts.length, 0, "uncovered 严禁携带私有概念命中");
        assert.ok(toolUncovered.suggestions.length > 0, "uncovered 必须给出确定性澄清建议");

        // --- 确定性三态（HTTP 直调端点）：covered / partial / uncovered + 逐字节一致 + ≤200ms ---
        const coveredHttp = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Zetaflow Engine",
        );
        const coveredAgain = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Zetaflow Engine",
        );
        assert.ok(
          coveredHttp.latencyMs < 200,
          `covered 预检耗时 ${coveredHttp.latencyMs}ms 必须 <200ms`,
        );
        assert.ok(
          coveredAgain.latencyMs < 200,
          `covered 复测耗时 ${coveredAgain.latencyMs}ms 必须 <200ms`,
        );
        assert.equal(coveredHttp.status, 200);
        const coveredBody = CheckAnswerableResponseSchema.parse(coveredHttp.json);
        assert.equal(coveredBody.status, "covered");
        assert.equal(
          coveredHttp.rawText,
          coveredAgain.rawText,
          "同问两次的预检响应必须逐字节一致（确定性三态，0 Token）",
        );
        const partialHttp = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Zetaflow Engine fibonacciq",
        );
        assert.ok(
          partialHttp.latencyMs < 200,
          `partial 预检耗时 ${partialHttp.latencyMs}ms 必须 <200ms`,
        );
        const partialBody = CheckAnswerableResponseSchema.parse(partialHttp.json);
        assert.equal(partialBody.status, "partial");
        assert.ok(partialBody.matched_concepts.some((m) => m.id === world.conceptAId));
        assert.ok(
          partialBody.missing_terms.includes("fibonacciq"),
          `缺失词必须包含 fibonacciq: ${JSON.stringify(partialBody.missing_terms)}`,
        );
        assert.ok(partialBody.suggestions.length > 0, "partial 必须给出确定性澄清建议");
        const uncoveredHttp = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Obsidianvault Ledger",
        );
        assert.ok(
          uncoveredHttp.latencyMs < 200,
          `uncovered 预检耗时 ${uncoveredHttp.latencyMs}ms 必须 <200ms`,
        );
        const uncoveredBody = CheckAnswerableResponseSchema.parse(uncoveredHttp.json);
        assert.equal(uncoveredBody.status, "uncovered");
        assert.equal(uncoveredBody.matched_concepts.length, 0, "私有域主题严禁泄漏命中概念");
        assert.ok(uncoveredBody.suggestions.length > 0);

        // --- v2.2 中文问句修复：整句中文问话 covered 与前缀问句 partial + search_concepts 引导 ---
        const zhCoveredHttp = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Zetaflow Engine 是什么？",
        );
        const zhCoveredBody = CheckAnswerableResponseSchema.parse(zhCoveredHttp.json);
        assert.equal(zhCoveredBody.status, "covered", "「Zetaflow Engine 是什么？」必须判 covered");
        assert.ok(zhCoveredBody.matched_concepts.some((m) => m.id === world.conceptAId));
        assert.equal(zhCoveredBody.missing_terms.length, 0);

        const zhPartialHttp = await postCheckAnswerable(
          startedServer.baseUrl,
          vault,
          "Zetaflow 是什么？",
        );
        const zhPartialBody = CheckAnswerableResponseSchema.parse(zhPartialHttp.json);
        assert.equal(zhPartialBody.status, "partial", "「Zetaflow 是什么？」必须判 partial");
        assert.ok(
          zhPartialBody.suggestions.some((s) => s.includes("search_concepts")),
          `partial 建议必须包含 search_concepts 引导，实际: ${JSON.stringify(zhPartialBody.suggestions)}`,
        );
      },
    );

    // -----------------------------------------------------------------------
    // M10-6 令牌轮换（双协议立即失效）
    // -----------------------------------------------------------------------
    await runCase(
      "M10-6 令牌失效（M18 语义升级）：rotate 管理面可用；rotate 前后本机令牌打 HTTP 网关均 401、多令牌模式下 stdio 亦 fail-closed；命名令牌签发→网关可用→吊销→立即 401 (AC-R10-01 / AC-R19-01 / EC-15)",
      async () => {
        const oldToken = world.readToken();
        const rotated = await fetchMcpConfigPayload(
          startedServer.baseUrl,
          vault,
          API_PATHS.MCP_TOKEN_ROTATE,
          "POST",
        );
        const newToken = rotated.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
        assert.ok(newToken, "轮换响应必须内嵌新令牌明文（复制即可用）");
        assert.notEqual(newToken, oldToken, "轮换后令牌必须变化");
        assert.equal(rotated.token_masked, maskBearerToken(newToken));
        assert.equal(world.readToken(), newToken, "库内 local-security.json 必须同步更新为新令牌");
        assert.equal(rotated.http_config.headers.Authorization, `Bearer ${newToken}`);

        // 旧令牌 HTTP：立即 401
        const staleHttp = await postMcpHttp(
          startedServer.baseUrl,
          vault,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "cheeses-e2e-mcp", version: "1.0.0" },
            },
          },
          { bearer: oldToken },
        );
        assert.equal(staleHttp.status, 401, `轮换后旧令牌必须立即 401，实际 ${staleHttp.status}`);

        // 旧令牌 stdio：新 spawn 立即拒绝（非零退出 fail-closed）
        const staleStdio = await runStdioExpectExit({
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: oldToken,
        });
        assert.ok(
          staleStdio.exitCode !== 0 && staleStdio.exitCode !== null,
          `轮换后旧令牌的 stdio spawn 必须以真实非零码退出，实际 exitCode=${String(staleStdio.exitCode)}, signal=${String(staleStdio.signal)}`,
        );

        // —— M18 契约语义：rotate 出的新「本机」令牌打 HTTP 网关恒 401（网关只认多令牌
        // 表，不是回归）；其 stdio 向下兼容面不受影响（freshStdio 保留）——
        const rotatedGateway = await postMcpHttp(
          startedServer.baseUrl,
          vault,
          {
            jsonrpc: "2.0",
            id: 2,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "cheeses-e2e-mcp", version: "1.0.0" },
            },
          },
          { bearer: newToken },
        );
        assert.equal(
          rotatedGateway.status,
          401,
          `rotate 新本机令牌打 HTTP 网关必须 401（M18 网关只认多令牌表），实际 ${rotatedGateway.status}`,
        );

        // —— M18 正向面对照：命名令牌签发 → HTTP initialize + tools/list 可用 ——
        const named = await world.mintToken("M10-6 命名令牌对照");
        const freshHttp = new HttpMcpClient(startedServer.baseUrl, named.token, vault);
        await freshHttp.initialize();
        const tools = (await freshHttp.request("tools/list", {})) as { tools?: unknown[] };
        assert.equal(tools.tools?.length, MCP_TOOL_NAMES.length, "命名令牌必须可完整列举 7 工具");

        // —— 吊销对抗：吊销后命名令牌 HTTP 立即 401 严拒不降级 ——
        const revokeRes = await fetch(
          `${startedServer.baseUrl}${apiPathHelpers.mcpTokenById(named.tokenId)}`,
          { method: "DELETE", signal: AbortSignal.timeout(20_000) },
        );
        assert.equal(revokeRes.status, 200, `命名令牌吊销必须 200: ${await revokeRes.text()}`);
        const revokedHttp = await postMcpHttp(
          startedServer.baseUrl,
          vault,
          {
            jsonrpc: "2.0",
            id: 3,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "cheeses-e2e-mcp", version: "1.0.0" },
            },
          },
          { bearer: named.token },
        );
        assert.equal(
          revokedHttp.status,
          401,
          `吊销后命名令牌必须立即 401，实际 ${revokedHttp.status}`,
        );

        // —— 多令牌模式对抗：存在命名令牌后，rotate 出的「本机」令牌在 stdio 同样
        // fail-closed 拒启（stderr 明示多令牌模式不再放行旧本机令牌）——
        const freshStdioExit = await runStdioExpectExit({
          CHEESES_LIBRARY_DIR: vault.dir,
          CHEESES_MCP_BEARER_TOKEN: newToken,
        });
        assert.ok(
          freshStdioExit.exitCode !== 0 && freshStdioExit.exitCode !== null,
          `多令牌模式下本机令牌 stdio spawn 必须 fail-closed 非零退出，实际 exitCode=${String(freshStdioExit.exitCode)}, signal=${String(freshStdioExit.signal)}`,
        );
        assert.ok(
          freshStdioExit.stderr.includes("fail-closed") && freshStdioExit.stderr.includes("令牌"),
          `本机令牌拒启 stderr 必须给出 fail-closed 原因与修复建议，实际 stderr: ${freshStdioExit.stderr.slice(0, 300)}`,
        );

        // connection-info 必须内嵌新令牌（复制即可用）
        const info = await fetchMcpConfigPayload(
          startedServer.baseUrl,
          vault,
          API_PATHS.MCP_CONNECTION_INFO,
          "GET",
        );
        assert.equal(info.stdio_config.env.CHEESES_MCP_BEARER_TOKEN, newToken);
        assert.equal(info.http_config.headers.Authorization, `Bearer ${newToken}`);
      },
    );

    // -----------------------------------------------------------------------
    // M10-7 审计落库
    // -----------------------------------------------------------------------
    await runCase(
      "M10-7 审计落库：GET /api/audit/logs 断言 mcp_query 成功与 blocked 行均记账（actor=AIConsumer，0 正文） (剧本 13④ / AC-R10-01 / EC-15)",
      async () => {
        const audit = (await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=200`,
          AuditLogsResponseSchema,
        )) as AuditLogsResponse;
        assert.ok(audit.items.length >= 1, "mcp_query 类别必须至少有一条记账行");
        const successRows = audit.items.filter(
          (row) => row.status === "ok" || row.status === "success",
        );
        const blockedRows = audit.items.filter(
          (row) => row.status !== "ok" && row.status !== "success",
        );
        assert.ok(
          successRows.some(
            (row) => row.operation !== undefined && MCP_TOOL_NAME_SET.has(row.operation),
          ),
          `成功记账行必须能对应到 7 只读工具名，实际 operations: ${audit.items.map((r) => r.operation).join(",")}`,
        );
        assert.ok(
          successRows.some((row) => row.actor === "AIConsumer"),
          "MCP 查询记账行必须以 AIConsumer 身份记账",
        );
        assert.ok(
          blockedRows.length >= 1,
          "401/403 blocked 尝试必须记账（EC-15：全部尝试记入 ai_audit_logs）",
        );
        const serialized = JSON.stringify(audit);
        assert.ok(
          !serialized.includes("顺序写盘索引") && !serialized.includes("私密台账"),
          "审计流水严禁记录笔记正文短语",
        );
      },
    );

    // -----------------------------------------------------------------------
    // M10-8 v2.2 命名令牌有效期与令牌级审计归因 / 跨步关联
    // -----------------------------------------------------------------------
    await runCase(
      "M10-8 v2.2 命名令牌有效期 + correlation_id 跨步关联 + token=<id> 审计归因（0 明文/哈希泄露）",
      async () => {
        // 1. 非法 / 过去 expires_at 必须 422 拦截
        for (const badExpiresAt of [
          "not-an-iso-date",
          "2026-12-31 23:59:59",
          new Date(Date.now() - 60_000).toISOString(),
        ]) {
          const badRes = await fetch(`${startedServer.baseUrl}${API_PATHS.MCP_TOKENS}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "非法有效期令牌",
              scoped_domain_ids: [world.authDomainId],
              expires_at: badExpiresAt,
            }),
            signal: AbortSignal.timeout(15_000),
          });
          assert.equal(
            badRes.status,
            422,
            `expires_at=${badExpiresAt} 必须返回 422，实际 ${badRes.status}: ${await badRes.text()}`,
          );
        }

        // 2. 签发短有效期令牌（+1500ms）→ 到期前可用（带 correlation_id）→ 过期后下一次 /mcp 立即 401
        const shortExpiry = new Date(Date.now() + 1500).toISOString();
        const ttlToken = await world.mintToken("v2.2 短期令牌", shortExpiry);
        const traceId = "corr-e2e-ttl-001";
        const ttlClient = new HttpMcpClient(startedServer.baseUrl, ttlToken.token, vault);
        await ttlClient.initialize();
        const readiness = McpCheckReadinessOutputSchema.parse(
          await ttlClient.callTool("check_readiness", { correlation_id: traceId }),
        );
        assert.equal(readiness.correlation_id, traceId);

        await new Promise<void>((resolve) => setTimeout(resolve, 1800));

        const expiredRes = await postMcpHttp(
          startedServer.baseUrl,
          vault,
          {
            jsonrpc: "2.0",
            id: 99,
            method: "tools/call",
            params: { name: "check_readiness", arguments: { correlation_id: traceId } },
          },
          { bearer: ttlToken.token },
        );
        assert.equal(
          expiredRes.status,
          401,
          `过期命名令牌在 HTTP /mcp 下一次请求必须立即 401，实际 ${expiredRes.status}`,
        );
        const expiredEnvelope = ApiErrorEnvelopeSchema.safeParse(JSON.parse(expiredRes.rawText));
        assert.ok(
          expiredEnvelope.success && expiredEnvelope.data.error.code === "MCP_UNAUTHORIZED",
        );

        // 3. 令牌级审计归因（token=<id>）与零明文/哈希泄露
        const audit = (await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=200`,
          AuditLogsResponseSchema,
        )) as AuditLogsResponse;
        const tracedRow = audit.items.find(
          (row) => row.correlation_id === traceId && row.operation === "check_readiness",
        );
        assert.ok(
          tracedRow,
          `ai_audit_logs 必须记录 correlation_id=${traceId} 的 check_readiness 行`,
        );
        assert.ok(
          tracedRow.summary.includes(`token=${ttlToken.tokenId}`),
          `audit.summary 必须含 token=${ttlToken.tokenId}，实际: ${tracedRow.summary}`,
        );
        const tokenHash = createHash("sha256").update(ttlToken.token).digest("hex");
        const serialized = JSON.stringify(audit);
        assert.ok(!serialized.includes(ttlToken.token), "审计日志严禁泄露令牌明文");
        assert.ok(!serialized.includes(tokenHash), "审计日志严禁泄露令牌 sha256 哈希");
      },
    );

    // -----------------------------------------------------------------------
    // M10-9 v3.15 W1 search_memory 无概念库目录授权开/撤端到端（0 → 1 → 0）
    // -----------------------------------------------------------------------
    await runCase(
      "M10-9 v3.15 W1 search_memory：无概念库目录未开放→开放→撤销依次返回 0/1/0 条（passage 双 null + 信任/鲜度/检索状态）",
      async () => {
        const zeroConceptVault = createIsolatedVault("cheeses-e2e-v315-memory-");
        let zeroServer: IsolatedServerHandle | null = null;
        try {
          writeTextFile(
            zeroConceptVault.dir,
            "ops/kafka-incident.md",
            ["# Kafka 故障复盘", "", "Kafka 消费组积压后通过扩容消费者节点恢复。", ""].join("\n"),
          );
          writeTextFile(
            zeroConceptVault.dir,
            "private/kafka-draft.md",
            ["# 私有草稿", "", "Kafka 私有备忘绝不对外暴露。", ""].join("\n"),
          );
          zeroServer = await startIsolatedServer({ vaultDir: zeroConceptVault.dir });
          const zeroApi = new ApiClient(zeroServer.baseUrl, zeroConceptVault);
          await scanLibraryViaApi(zeroServer.baseUrl);

          // 确认库中确实 0 概念
          const conceptList = await zeroApi.expectSuccess(
            "GET",
            API_PATHS.CONCEPTS,
            ListConceptsResponseSchema,
          );
          assert.equal(conceptList.items.length, 0, "本用例金库必须为 0 概念");

          // 签发命名令牌（建一个 0 概念空域用于令牌域校验，保持库中 0 概念）
          const emptyDomain = await zeroApi.expectSuccess(
            "POST",
            API_PATHS.DOMAINS,
            DomainWriteResponseSchema,
            { name: "运维空域" },
          );
          await zeroApi.expectSuccess(
            "PATCH",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            UpdateAccessPolicyResponseSchema,
            { mcp_exposure: { allowed_domain_ids: [emptyDomain.domain.id] } },
          );
          const mintRes = await fetch(`${zeroServer.baseUrl}${API_PATHS.MCP_TOKENS}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "v3.15 无概念测试令牌",
              scoped_domain_ids: [emptyDomain.domain.id],
            }),
            signal: AbortSignal.timeout(15_000),
          });
          assert.equal(
            mintRes.status,
            200,
            `POST /api/mcp/tokens 应返回 200，实际 ${mintRes.status}`,
          );
          const minted = McpTokenCreatedResponseSchema.parse(await mintRes.json());
          const memClient = new HttpMcpClient(zeroServer.baseUrl, minted.token, zeroConceptVault);
          await memClient.initialize();

          // 1) 目录未开放 → 0 条
          const offRes = McpSearchMemoryOutputSchema.parse(
            await memClient.callTool("search_memory", {
              query: "Kafka",
              limit: 10,
              correlation_id: "corr-e2e-v315-off",
            }),
          );
          assert.equal(offRes.items.length, 0);
          assert.equal(offRes.total, 0);
          assert.equal(offRes.correlation_id, "corr-e2e-v315-off");

          // 2) 仅开放 ops 目录 → 1 条（recall_route=passage, concept_id=null, concept_name=null）
          await zeroApi.expectSuccess(
            "PATCH",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            UpdateAccessPolicyResponseSchema,
            { passage_exposure: { enabled: true, allowed_dir_prefixes: ["ops"] } },
          );
          const onRes = McpSearchMemoryOutputSchema.parse(
            await memClient.callTool("search_memory", {
              query: "Kafka",
              limit: 10,
              correlation_id: "corr-e2e-v315-on",
            }),
          );
          assert.equal(onRes.items.length, 1);
          assert.equal(onRes.total, 1);
          assert.equal(onRes.correlation_id, "corr-e2e-v315-on");
          const hit = onRes.items[0]!;
          assert.equal(hit.recall_route, "passage");
          assert.equal(hit.concept_id, null);
          assert.equal(hit.concept_name, null);
          assert.equal(hit.relative_path, "ops/kafka-incident.md");
          assert.ok(hit.start_line >= 1 && hit.end_line >= hit.start_line);
          assert.ok(hit.excerpt.includes("Kafka"));
          assert.equal(hit.content_trust, MCP_CONTENT_TRUST_UNTRUSTED);
          assert.equal(hit.source_type, MCP_SOURCE_TYPE_USER_NOTE);
          assert.equal(hit.freshness, "fresh");
          assert.equal(hit.retrieval_status, "degraded");
          assert.equal(hit.degraded_reason, "embedding_not_configured");
          assert.ok(!JSON.stringify(onRes).includes("kafka-draft"));

          // 3) 撤销开放 → 回到 0 条
          await zeroApi.expectSuccess(
            "PATCH",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            UpdateAccessPolicyResponseSchema,
            { passage_exposure: { enabled: false, allowed_dir_prefixes: [] } },
          );
          const revokedRes = McpSearchMemoryOutputSchema.parse(
            await memClient.callTool("search_memory", {
              query: "Kafka",
              limit: 10,
              correlation_id: "corr-e2e-v315-revoked",
            }),
          );
          assert.equal(revokedRes.items.length, 0);
          assert.equal(revokedRes.total, 0);
          assert.equal(revokedRes.correlation_id, "corr-e2e-v315-revoked");

          // 验证审计落库与 correlation_id 贯通
          const audit = (await zeroApi.expectSuccess(
            "GET",
            `${API_PATHS.AUDIT_LOGS}?category=mcp_query&limit=50`,
            AuditLogsResponseSchema,
          )) as AuditLogsResponse;
          for (const cid of ["corr-e2e-v315-off", "corr-e2e-v315-on", "corr-e2e-v315-revoked"]) {
            assert.ok(
              audit.items.some(
                (row) => row.correlation_id === cid && row.operation === "search_memory",
              ),
              `审计必须记录 correlation_id=${cid} 的 search_memory 调用`,
            );
          }
        } finally {
          await zeroServer?.stop();
          zeroConceptVault.cleanup();
        }
      },
    );

    await runCase(
      "M10-10 v3.16 W3 0 知识域纯目录原段命名令牌 E2E（AC-R10-20）：概念门恒 0、开放原段命中、未开放/排除零泄露、吊销即 401",
      async () => {
        const zeroDomainVault = createIsolatedVault("cheeses-mcp-v316-zero-dom-");
        let zeroDomServer: IsolatedServerHandle | null = null;
        try {
          fs.mkdirSync(path.join(zeroDomainVault.dir, "ops/private"), { recursive: true });
          fs.mkdirSync(path.join(zeroDomainVault.dir, "drafts"), { recursive: true });
          fs.writeFileSync(
            path.join(zeroDomainVault.dir, "ops/redis-case.md"),
            "# Redis 故障排查\n\nzerodomaine2e 连接池耗尽排查步骤。\n",
            "utf8",
          );
          fs.writeFileSync(
            path.join(zeroDomainVault.dir, "drafts/redis-draft.md"),
            "# Redis 草稿\n\nzerodomaine2e 未开放草稿不可泄露。\n",
            "utf8",
          );
          fs.writeFileSync(
            path.join(zeroDomainVault.dir, "ops/private/redis-secret.md"),
            "# Redis 机密\n\nzerodomaine2e 排除目录不可泄露。\n",
            "utf8",
          );

          zeroDomServer = await startIsolatedServer({ vaultDir: zeroDomainVault.dir });
          const api = new ApiClient(zeroDomServer.baseUrl, zeroDomainVault);
          await scanLibraryViaApi(zeroDomServer.baseUrl);

          const dom = await api.expectSuccess(
            "POST",
            API_PATHS.DOMAINS,
            DomainWriteResponseSchema,
            { name: "全局开放缓存域" },
          );
          await fetch(`${zeroDomServer.baseUrl}${API_PATHS.CONCEPTS}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "zerodomaine2e 概念",
              summary: "全局开放但 0 域令牌不可见。",
              key_points: [],
              domain_ids: [dom.domain.id],
              aliases: [],
              tags: [],
              properties: {},
            }),
            signal: AbortSignal.timeout(15_000),
          });
          await fetch(`${zeroDomServer.baseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path_prefix: "ops/private" }),
            signal: AbortSignal.timeout(15_000),
          });
          await api.expectSuccess(
            "PATCH",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            UpdateAccessPolicyResponseSchema,
            {
              mcp_exposure: { allowed_domain_ids: [dom.domain.id] },
              passage_exposure: { enabled: true, allowed_dir_prefixes: ["ops"] },
            },
          );

          const mintRes = await fetch(`${zeroDomServer.baseUrl}${API_PATHS.MCP_TOKENS}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "v3.16 E2E 纯目录令牌", scoped_domain_ids: [] }),
            signal: AbortSignal.timeout(15_000),
          });
          assert.equal(mintRes.status, 200, "允许签发 scoped_domain_ids=[] 令牌");
          const minted = McpTokenCreatedResponseSchema.parse(await mintRes.json());
          assert.deepEqual(minted.info.scoped_domain_ids, []);

          const client = new HttpMcpClient(zeroDomServer.baseUrl, minted.token, zeroDomainVault);
          await client.initialize();

          const readiness = (await client.callTool("check_readiness", {})) as {
            authorized_domains_count: number;
            authorized_concepts_count: number;
          };
          assert.equal(readiness.authorized_domains_count, 0);
          assert.equal(readiness.authorized_concepts_count, 0);

          const concepts = (await client.callTool("search_concepts", {
            query: "zerodomaine2e",
            limit: 10,
          })) as { total: number; concepts: unknown[] };
          assert.equal(concepts.total, 0);
          assert.deepEqual(concepts.concepts, []);

          const passages = (await client.callTool("search_passages", {
            query: "zerodomaine2e",
            limit: 10,
          })) as { items: Array<{ relative_path: string }> };
          assert.ok(passages.items.length >= 1);
          assert.ok(passages.items.every((p) => p.relative_path === "ops/redis-case.md"));

          const memory = McpSearchMemoryOutputSchema.parse(
            await client.callTool("search_memory", {
              query: "zerodomaine2e",
              limit: 10,
              correlation_id: "corr-e2e-v316-zero-domain",
            }),
          );
          assert.ok(memory.items.length >= 1);
          assert.ok(memory.items.every((i) => i.recall_route === "passage"));
          assert.ok(memory.items.every((i) => i.concept_id === null && i.concept_name === null));
          assert.ok(memory.items.every((i) => i.relative_path === "ops/redis-case.md"));
          assert.ok(!JSON.stringify(memory).includes("redis-draft"));
          assert.ok(!JSON.stringify(memory).includes("redis-secret"));

          // 吊销后下一次请求即 401
          const revokeRes = await fetch(
            `${zeroDomServer.baseUrl}${API_PATHS.MCP_TOKEN_BY_ID.replace(":id", minted.info.token_id)}`,
            { method: "DELETE", signal: AbortSignal.timeout(15_000) },
          );
          assert.equal(revokeRes.status, 200);
          const afterRevoke = await fetch(
            `${zeroDomServer.baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${minted.token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
              signal: AbortSignal.timeout(15_000),
            },
          );
          assert.equal(afterRevoke.status, 401);
        } finally {
          await zeroDomServer?.stop();
          zeroDomainVault.cleanup();
        }
      },
    );
  } finally {
    await server?.stop();
    vault.cleanup();
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  console.log(`\n=== MCP 双协议套件完成: ${passed} passed, ${failed} failed ===`);
  return { passed, failed, results };
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function assertMcpToolList(tools: ReadonlyArray<{ name?: unknown; inputSchema?: unknown }>): void {
  assert.equal(
    tools.length,
    MCP_TOOL_NAMES.length,
    `tools/list 必须恰返回 7 个工具，实际 ${tools.length}`,
  );
  const names = tools.map((tool) => tool.name);
  for (const name of names) {
    assert.ok(
      typeof name === "string" && MCP_TOOL_NAME_SET.has(name),
      `工具名 ${String(name)} 不在 7 只读工具白名单内（结构性 0 写工具）`,
    );
  }
  assert.equal(new Set(names).size, MCP_TOOL_NAMES.length, "工具名不得重复");
  assert.deepEqual(
    [...names].sort(),
    [...MCP_TOOL_NAMES].sort(),
    "tools/list 必须恰为白名单全量（无 ask_question、无写工具）",
  );
  for (const tool of tools) {
    assert.ok(
      typeof tool.inputSchema === "object" && tool.inputSchema !== null,
      `工具 ${String(tool.name)} 必须声明 inputSchema`,
    );
  }
}

function assertMcpConnectionInfo(
  info: McpConnectionInfoResponse,
  expected: {
    token: string;
    port: number;
    vaultDir: string;
    vaultRealDir: string;
    authDomainCount: number;
    authConceptCount: number;
  },
): void {
  assert.equal(info.token_masked, maskBearerToken(expected.token));
  assert.equal(info.authorized_domains_count, expected.authDomainCount);
  assert.equal(info.authorized_concepts_count, expected.authConceptCount);
  assert.equal(info.stdio_config.type, "stdio");
  assert.ok(info.stdio_config.command.length > 0);
  assert.ok(
    info.stdio_config.args.some((arg) => arg.endsWith("mcp-stdio.ts")),
    `stdio 配置 args 必须包含 mcp-stdio.ts 本机入口绝对路径，实际 ${JSON.stringify(info.stdio_config.args)}`,
  );
  assert.equal(
    info.stdio_config.env.CHEESES_MCP_BEARER_TOKEN,
    expected.token,
    "stdio 配置必须内嵌真实 Bearer 令牌（复制即可用）",
  );
  assert.ok(
    info.stdio_config.env.CHEESES_LIBRARY_DIR === expected.vaultDir ||
      info.stdio_config.env.CHEESES_LIBRARY_DIR === expected.vaultRealDir,
    `stdio 配置必须内嵌隔离知识库目录（复制即可用），实际 ${String(info.stdio_config.env.CHEESES_LIBRARY_DIR)}`,
  );
  assert.equal(info.http_config.type, "streamable_http");
  assert.equal(
    info.http_config.url,
    `http://127.0.0.1:${expected.port}${API_PATHS.MCP_HTTP_ENDPOINT}`,
    "HTTP 配置必须指向回环 /mcp",
  );
  assert.equal(
    info.http_config.headers.Authorization,
    `Bearer ${expected.token}`,
    "HTTP 配置必须内嵌真实 Bearer 令牌",
  );
  assert.deepEqual(
    [...info.tools].sort(),
    [...MCP_TOOL_NAMES].sort(),
    "connection-info 的 tools 必须恰为 7 只读工具白名单全量",
  );
}

/**
 * MCP 管理端点（connection-info / token rotate）专项读取器：
 * 该响应是「复制即可用」运行时载荷，按契约必须内嵌宿主机工具链绝对路径
 * （command / args / CHEESES_LIBRARY_DIR）与明文令牌，故不能走 ApiClient 的
 * 全量路径泄露红线；改用专项断言——明文令牌只允许出现在两处配置槽位，
 * 库路径只允许出现在 stdio_config 三个槽位，其余载荷 0 绝对路径泄露。
 */
async function fetchMcpConfigPayload(
  baseUrl: string,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
  routePath: string,
  method: "GET" | "POST",
): Promise<McpConnectionInfoResponse> {
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers: method === "POST" ? { "content-type": "application/json" } : undefined,
    body: method === "POST" ? "{}" : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assert.equal(
    res.status,
    200,
    `${method} ${routePath} 必须 200，实际 ${res.status}: ${rawText.slice(0, 300)}`,
  );
  const parsed = McpConnectionInfoResponseSchema.safeParse(JSON.parse(rawText));
  assert.ok(
    parsed.success,
    `${routePath} 响应不符合 McpConnectionInfoResponseSchema: ${parsed.success ? "" : parsed.error.message}`,
  );
  const info = parsed.data;

  // 令牌只允许出现在两处「复制即可用」配置槽位
  const token = info.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
  assert.ok(token, "stdio 配置 env 必须内嵌 CHEESES_MCP_BEARER_TOKEN 明文令牌");
  assert.match(token, /^[0-9a-f]{64}$/, "stdio 配置槽位必须内嵌 64 位 hex 明文令牌");
  const withoutTokenSlots = rawText
    .replaceAll(token, "<token-slot>")
    .replaceAll(info.token_masked, "<masked-slot>");
  assert.ok(
    !withoutTokenSlots.includes(token),
    "明文令牌严禁出现在 stdio_config.env 与 http_config.headers.Authorization 之外的任何位置",
  );

  // 绝对路径只允许出现在 stdio 工具链槽位（command / args / CHEESES_LIBRARY_DIR）
  const redacted = JSON.stringify({
    ...info,
    stdio_config: {
      ...info.stdio_config,
      command: "<command-slot>",
      args: ["<args-slot>"],
      env: { ...info.stdio_config.env, CHEESES_LIBRARY_DIR: "<library-slot>" },
    },
  });
  for (const needle of [vault.dir, vault.realDir, "/var/folders", "/private/var", "/tmp/"]) {
    assert.ok(
      !redacted.includes(needle),
      `${routePath} 在 stdio 工具链槽位之外泄露了绝对路径片段 "${needle}"`,
    );
  }
  return info;
}

async function postCheckAnswerable(
  baseUrl: string,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
  question: string,
): Promise<{ status: number; rawText: string; json: unknown; latencyMs: number }> {
  const started = performance.now();
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_CHECK_ANSWERABLE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
    signal: AbortSignal.timeout(15_000),
  });
  const latencyMs = performance.now() - started;
  const rawText = await res.text();
  assertNoPathLeakage(rawText, vault, `POST ${API_PATHS.MCP_CHECK_ANSWERABLE} (${res.status})`);
  assert.equal(res.status, 200, `预检必须 200，实际 ${res.status}: ${rawText.slice(0, 200)}`);
  return { status: res.status, rawText, json: JSON.parse(rawText) as unknown, latencyMs };
}

// 直接以 `tsx tests/e2e/mcp-protocols.test.ts` 运行
const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  runMcpProtocolsSuite()
    .then(({ failed }) => {
      process.exit(failed === 0 ? 0 : 1);
    })
    .catch((err: unknown) => {
      console.error("[FATAL] MCP 双协议套件运行器异常退出:", err);
      process.exit(1);
    });
}
