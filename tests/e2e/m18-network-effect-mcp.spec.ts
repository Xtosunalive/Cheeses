import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  API_PATHS,
  type ApiErrorEnvelope,
  ApiErrorEnvelopeSchema,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  type DiscoveryRunResponse,
  DiscoveryRunResponseSchema,
  DomainWriteResponseSchema,
  type GraphResponse,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ListOrgUsersResponseSchema,
  ListPendingRelationsResponseSchema,
  ListProposalsResponseSchema,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpCheckAnswerableOutputSchema,
  McpCheckReadinessOutputSchema,
  type McpConnectionInfoResponse,
  McpConnectionInfoResponseSchema,
  McpTokenCreatedResponseSchema,
  McpTokenListResponseSchema,
  McpTokenRevokeResponseSchema,
  type McpToolName,
  McpToolNotFoundSchema,
  OrgSyncResponseSchema,
  PendingRelationConfirmResponseSchema,
  ProposalActionResponseSchema,
  ProposalQueuedResponseSchema,
  PutDomainStewardsResponseSchema,
  ScanLibraryResponseSchema,
  UpdateAccessPolicyResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, openCollabSqlite } from "./api-e2e-context.js";
import { expect, startIsolatedFullStack, test } from "./browser-helpers.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  assertNoPathLeakage,
  createIsolatedVault,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";
import {
  type MockLlmEndpoint,
  type RecordedLlmRequest,
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

/**
 * v2.0 M18 隔离端到端套件（剧本 21 全链 / AC-R18-01~02 / AC-R19-01 / ARE 4 项 /
 * 并发写压测；m18-preflight-checklist 第 12、14 条）：
 * - 全程 `os.tmpdir()` 隔离库 + 随机空闲端口，绝不触碰真实笔记库与常驻实例；
 * - A：跨人发现全链（双端作者部门出处 Stage 2 语义候选关系、确认前图谱 0 渲染、
 *      跨作者归并路由 Steward 提案、审批后图谱显式边显现）+ ARE-1 只读差分 +
 *      ARE-3 HTTP vs MCP 等效对照；
 * - B：ARE-4 截断运行时注入（LLM 客户端层 mock `finish_reason=length`）：首轮截断
 *      缩量重试成功不回喂残文、持续截断诚实失败 + `truncated:*` 水位防白烧、
 *      Wiki 截断 502 AI_OUTPUT_TRUNCATED、`incomplete_batches` 显式口径；
 * - C：同名异人消歧 id 面（研发部·架构师 vs 财务部·会计，检索/划词/候选三位置）
 *      与多令牌 MCP 域子集隔离（互相不可见、total 0 泄露、吊销即时 401、非 Owner 403）；
 * - D：ARE-2 幂等与并发写压测（重复暂存幂等、并发重复确认恰好一次、批量确认重试
 *      零重复副作用、409 同字段冲突 + 一键转提案 API 闭环 + 并发重复审批恰好一次生效）；
 * - E：浅/深双主题实拍（test-results/m18-theme-shots/，playwright.config outputDir
 *      约定产物目录；McpTokensCard / CrossUserClusterCard / 消歧展示位 /
 *      incomplete_batches 警告态 × 浅/深两套）。
 * 防假绿：依赖 Agent-Server / Agent-Web 未落地面的用例直接显式失败（绝不 skip），
 * 待汇合清单见 QA 最终报告。
 */

const requireFromServer = createRequire(
  path.join(import.meta.dirname, "../../apps/server/src/app.js"),
);
interface IndexSqliteReadonly {
  prepare(sql: string): {
    get: (...params: unknown[]) => unknown;
    all: (...params: unknown[]) => unknown[];
  };
  close(): void;
}

const SqliteDb = requireFromServer("better-sqlite3") as unknown as new (
  filePath: string,
  options?: { readonly readonly?: boolean; readonly fileMustExist?: boolean },
) => IndexSqliteReadonly;

/** 只读打开派生索引 index.sqlite（读 ai_runs 截断水位等运行态；绝不写）。 */
function openIndexSqliteReadOnly(vaultDir: string): IndexSqliteReadonly {
  const dbPath = path.join(vaultDir, ".cheeses", "index.sqlite");
  assert.ok(fs.existsSync(dbPath), `index.sqlite 不存在: ${dbPath}`);
  return new SqliteDb(dbPath, { readonly: true, fileMustExist: true });
}

// ---------------------------------------------------------------------------
// 通用夹具辅助
// ---------------------------------------------------------------------------

const OWNER_PASSWORD = "OwnerPass123!";

interface OwnerHandle {
  readonly api: ApiClient;
  readonly userId: string;
}

async function bootstrapOwner(
  server: IsolatedServerHandle,
  vault: IsolatedVault,
  bootstrapToken: string,
): Promise<OwnerHandle> {
  const api = new ApiClient(server.baseUrl, vault);
  const booted = await api.expectSuccess(
    "POST",
    API_PATHS.AUTH_BOOTSTRAP_OWNER,
    AuthSessionResponseSchema,
    {
      bootstrap_token: bootstrapToken,
      username: "owner",
      password: OWNER_PASSWORD,
      name: "主理人",
      email: "owner@example.com",
    },
    [200, 201],
    { captureSetCookie: true },
  );
  return { api, userId: booted.user.user_id };
}

async function loginAs(
  server: IsolatedServerHandle,
  vault: IsolatedVault,
  username: string,
  password: string,
): Promise<ApiClient> {
  const client = new ApiClient(server.baseUrl, vault);
  await client.expectSuccess(
    "POST",
    API_PATHS.AUTH_LOGIN,
    AuthSessionResponseSchema,
    { username, password },
    [200],
    { captureSetCookie: true },
  );
  return client;
}

interface OrgMemberSpec {
  readonly ref: string;
  readonly name: string;
  readonly alias: string;
  readonly department: string;
  readonly role: string;
  readonly username: string;
  readonly password: string;
}

interface OrgMember extends OrgMemberSpec {
  readonly userId: string;
}

/**
 * 组织 CSV 同步 + 批量建号（全部虚构人员，example.com 假邮箱与运营商示例号段）。
 * 返回按 ref 索引的成员表（含服务端 user_id）。
 */
async function seedOrgMembers(
  ownerApi: ApiClient,
  specs: ReadonlyArray<OrgMemberSpec>,
): Promise<ReadonlyMap<string, OrgMember>> {
  const csv = [
    "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
    ...specs.map(
      (m, i) =>
        `${m.ref},E9${i + 1},${m.name},${m.alias},${m.department},${m.role},${m.ref}@example.com,138000200${i + 1},active`,
    ),
  ].join("\n");
  const synced = await ownerApi.expectSuccess(
    "POST",
    API_PATHS.ORG_SYNC,
    OrgSyncResponseSchema,
    { format: "csv", payload: csv },
    [200, 201],
  );
  assert.ok(synced.synced_users >= specs.length, "组织成员必须全部同步入库");

  const usersRes = await ownerApi.expectSuccess(
    "GET",
    API_PATHS.ORG_USERS,
    ListOrgUsersResponseSchema,
  );
  const result = new Map<string, OrgMember>();
  for (const spec of specs) {
    const user = usersRes.users.find(
      (u) => u.name === spec.name && u.department_name === spec.department,
    );
    assert.ok(user, `组织成员（${spec.department}·${spec.name}）必须同步入库`);
    await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
      user_id: user.user_id,
      username: spec.username,
      password: spec.password,
      system_role: "contributor",
    });
    result.set(spec.ref, { ...spec, userId: user.user_id });
  }
  return result;
}

/**
 * ARE-1 受保护状态快照：真身文件集合哈希（全库文件，排除 `.cheeses` 派生区与
 * `.git/.obsidian`）+ collab.sqlite 关键权威表内容哈希（读写全维度）。
 */
function snapshotProtectedState(vault: IsolatedVault): {
  files: string;
  collab: string;
  collabByTable: Record<string, string>;
} {
  const truthFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".cheeses" || entry.name === ".git" || entry.name === ".obsidian") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        truthFiles.push(path.relative(vault.dir, full).split(path.sep).join("/"));
      }
    }
  };
  walk(vault.dir);
  truthFiles.sort();
  const filesHash = crypto.createHash("sha256");
  for (const rel of truthFiles) {
    filesHash.update(rel);
    filesHash.update(fs.readFileSync(path.join(vault.dir, rel)));
  }
  const db = openCollabSqlite(vault.dir, true);
  try {
    const tables = [
      "accounts",
      "org_users",
      "org_departments",
      "change_proposals",
      "activity_events",
      "hash_audit_entries",
      "mcp_tokens",
      "system_change_cursors",
      "concept_revisions",
    ];
    const collabHash = crypto.createHash("sha256");
    const collabByTable: Record<string, string> = {};
    for (const table of tables) {
      // mcp_tokens.last_used_at 是只读消费的运营元数据（MCP 读会 touch），不入差分面；
      // 其余全部列（含吊销态/域绑定）仍受差分保护
      const projection =
        table === "mcp_tokens"
          ? "token_id, name, token_hash, token_prefix, scoped_domain_ids_json, created_by_user_id, revoked_at, created_at"
          : "*";
      const rows = db.prepare(`SELECT ${projection} FROM ${table} ORDER BY rowid`).all();
      const tableHash = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
      collabByTable[table] = tableHash;
      collabHash.update(table);
      collabHash.update(tableHash);
    }
    return {
      files: filesHash.digest("hex"),
      collab: collabHash.digest("hex"),
      collabByTable,
    };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// 精简 MCP Streamable HTTP 客户端（会话头自适应；与 mcp-protocols 同惯法的紧凑版）
// ---------------------------------------------------------------------------

interface JsonRpcMessage {
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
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

class McpHttpClient {
  private nextId = 1;
  private sessionId: string | null = null;
  private initialized = false;

  constructor(
    private readonly baseUrl: string,
    private readonly bearer: string,
    private readonly vault: Pick<IsolatedVault, "dir" | "realDir">,
  ) {}

  private async post(payload: unknown): Promise<{
    status: number;
    messages: JsonRpcMessage[];
    sessionId: string | null;
    rawText: string;
  }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.bearer}`,
    };
    if (this.sessionId) {
      headers["mcp-session-id"] = this.sessionId;
    }
    const res = await fetch(`${this.baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
    const rawText = await res.text();
    assertNoPathLeakage(rawText, this.vault, `POST /mcp (${res.status})`);
    const contentType = res.headers.get("content-type") ?? "";
    const messages = contentType.includes("text/event-stream")
      ? parseSseMessages(rawText)
      : rawText.trim().length > 0
        ? [JSON.parse(rawText) as JsonRpcMessage]
        : [];
    return {
      status: res.status,
      messages,
      sessionId: res.headers.get("mcp-session-id"),
      rawText,
    };
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }
    const first = await this.post({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "cheeses-e2e-m18", version: "1.0.0" },
      },
    });
    assert.equal(first.status, 200, `initialize 必须 200: ${first.rawText.slice(0, 200)}`);
    if (first.sessionId) {
      this.sessionId = first.sessionId;
      await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
    }
    this.initialized = true;
  }

  /** 原始 POST（供 401 严拒断言使用，不做任何初始化假设）。 */
  async rawPost(payload: unknown): Promise<{ status: number }> {
    return { status: (await this.post(payload)).status };
  }

  async callTool(name: McpToolName, args: Record<string, unknown>): Promise<unknown> {
    await this.ensureInitialized();
    const id = this.nextId++;
    const exchange = await this.post({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(
      exchange.status,
      200,
      `tools/call ${name} 必须 200: ${exchange.rawText.slice(0, 200)}`,
    );
    const message = exchange.messages.find((m) => m.id === id);
    assert.ok(message, `tools/call ${name} 必须返回 JSON-RPC 响应`);
    assert.ok(!message.error, `tools/call ${name} 不得返回 JSON-RPC error`);
    const result = message.result as
      | { isError?: unknown; structuredContent?: unknown; content?: unknown }
      | undefined;
    assert.notEqual(result?.isError, true, `tools/call ${name} 结果不得为 isError`);
    if (result?.structuredContent !== undefined) {
      return result.structuredContent;
    }
    const contentBlocks = Array.isArray(result?.content) ? result.content : [];
    const firstText = contentBlocks.find(
      (item) =>
        typeof item === "object" && item !== null && (item as { type?: unknown }).type === "text",
    ) as { text?: string } | undefined;
    assert.ok(firstText?.text, `tools/call ${name} 缺少 text 内容块`);
    return JSON.parse(firstText.text) as unknown;
  }
}

function assertMcpNotFound(output: unknown, context: string): void {
  const parsed = McpToolNotFoundSchema.safeParse(output);
  assert.ok(
    parsed.success,
    `${context} 必须返回统一 NOT_FOUND 形态: ${JSON.stringify(output).slice(0, 300)}`,
  );
  assert.ok(parsed.data.correlation_id.length > 0, `${context} 必须回传 correlation_id`);
  assert.equal(
    JSON.stringify({ status: parsed.data.status, message: parsed.data.message }),
    JSON.stringify({ status: "NOT_FOUND", message: MCP_TOOL_NOT_FOUND_MESSAGE }),
    `${context} 的 NOT_FOUND 输出必须逐字节同形（防存在性泄露）`,
  );
}

/**
 * MCP 管理端点专项读取（与 m10 spec 同构）：connection-info 是「复制即可用」运行时载荷，
 * 按契约内嵌宿主机绝对路径与明文令牌，走专项槽位放行而非全量路径红线；其余槽位必须 0 泄露。
 */
/**
 * 多令牌签发专项读取（与 connection-info 同构）：签发响应按契约内嵌 stdio/http 复制即用
 * 配置（宿主机绝对路径 + 一次性明文令牌），走专项槽位放行；其余槽位必须 0 泄露。
 */
async function createMcpTokenScoped(
  baseUrl: string,
  ownerApi: ApiClient,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
  body: { name: string; scoped_domain_ids: string[] },
): Promise<{ token: string; info: { token_id: string; name: string; status: string } }> {
  const cookie = ownerApi.getCookie();
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_TOKENS}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : undefined),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assert.equal(res.status, 200, `POST /api/mcp/tokens 必须 200: ${rawText.slice(0, 200)}`);
  const parsed = McpTokenCreatedResponseSchema.parse(JSON.parse(rawText));
  assertNoPathLeakage(
    JSON.stringify({ info: parsed.info }),
    vault,
    "mcp tokens create（stdio/http 复制配置槽位之外的载荷）",
  );
  return { token: parsed.token, info: parsed.info };
}

/** connection-info 专项读取：运行时载荷按契约内嵌宿主机绝对路径与明文令牌（见上）。
 * 走专项槽位放行而非全量路径红线；其余载荷槽位必须 0 泄露。
 */
async function fetchConnectionInfo(
  baseUrl: string,
  ownerApi: ApiClient,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
): Promise<McpConnectionInfoResponse> {
  const cookie = ownerApi.getCookie();
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_CONNECTION_INFO}`, {
    headers: cookie ? { cookie } : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assert.equal(res.status, 200, `connection-info 必须 200: ${rawText.slice(0, 200)}`);
  const info = McpConnectionInfoResponseSchema.parse(JSON.parse(rawText));
  assertNoPathLeakage(
    JSON.stringify({
      token_masked: info.token_masked,
      authorized_domains_count: info.authorized_domains_count,
      authorized_concepts_count: info.authorized_concepts_count,
      tools: info.tools,
    }),
    vault,
    "connection-info（stdio 工具链槽位之外的载荷）",
  );
  return info;
}

/** mock 请求按标记计数（隔离各文档/任务的调用次数断言）。 */
function countMockRequests(
  requests: readonly RecordedLlmRequest[],
  marker: string,
  excludeClustering = true,
): RecordedLlmRequest[] {
  return requests.filter(
    (req) =>
      req.rawBody.includes(marker) &&
      (!excludeClustering || !req.rawBody.includes("【跨篇同义归并候选清单】")),
  );
}

/** 构造指定 finish_reason 的 chat.completion 回包（截断运行时注入用）。 */
function chatCompletionWith(content: string, finishReason: string): unknown {
  const base = buildChatCompletion(content) as {
    choices: Array<{ finish_reason: string }>;
  };
  const choice = base.choices[0];
  assert.ok(choice, "chat.completion 回包必须带 choices[0]");
  choice.finish_reason = finishReason;
  return base;
}

function discoveryJson(payload: {
  concepts: ReadonlyArray<{ name: string; summary: string; locator: string; excerpt: string }>;
  relations?: ReadonlyArray<{
    source_name: string;
    target_name: string;
    relation_type: string;
    rationale: string;
    locator: string;
    excerpt: string;
  }>;
}): string {
  return JSON.stringify({
    concepts: payload.concepts.map((c) => ({
      name: c.name,
      summary: c.summary,
      key_points: [`${c.name} 的核心要点`],
      properties: {},
      evidence: [{ locator: c.locator, excerpt: c.excerpt }],
    })),
    relations: (payload.relations ?? []).map((r) => ({
      source_name: r.source_name,
      target_name: r.target_name,
      relation_type: r.relation_type,
      rationale: r.rationale,
      evidence: [{ locator: r.locator, excerpt: r.excerpt }],
    })),
    clusters: [],
  });
}

/** 契约消歧标签格式（与 domains/org/disambiguation 单源同形）：`姓名（部门 · 角色）`。 */
function disambiguationLabel(user: {
  name: string;
  department_name?: string;
  role_title: string;
}): string {
  const meta = [user.department_name?.trim(), user.role_title.trim()].filter(Boolean);
  return meta.length === 0 ? user.name : `${user.name}（${meta.join(" · ")}）`;
}

/** GET /api/documents/tree 的宽松行投影（id/relative_path/content_hash/author_user_id）。 */
interface TreeItemLoose {
  readonly id: string;
  readonly relative_path: string;
  readonly content_hash: string;
  readonly author_user_id?: string | null;
}

async function fetchTreeItems(api: ApiClient): Promise<TreeItemLoose[]> {
  const res = await api.request("GET", API_PATHS.DOCUMENTS_TREE);
  assert.equal(res.status, 200, `documents tree 必须 200: ${res.rawText.slice(0, 200)}`);
  const parsed = res.json as { items?: TreeItemLoose[] };
  assert.ok(Array.isArray(parsed.items), "documents tree 必须返回 items 数组");
  return parsed.items;
}

/**
 * GET /api/graph 读取（契约真身 `GraphResponseSchema` 严格校验）：
 * HTTP 200 + Zod parse 双重把关——响应形态异常（缺字段/错字段名/非数组）直接抛错，
 * 绝不让「确认前 0 渲染」类断言因形态异常而静默空真。
 */
async function fetchGraph(api: ApiClient): Promise<GraphResponse> {
  const res = await api.request("GET", API_PATHS.GRAPH);
  assert.equal(res.status, 200, `graph 必须 200: ${res.rawText.slice(0, 200)}`);
  return GraphResponseSchema.parse(res.json);
}

/** GET /api/search 的消歧 id 面投影（概念命中 owner_user_id + 文档命中 author_user_id）。 */
async function searchDisambiguationFace(
  api: ApiClient,
  q: string,
): Promise<{ conceptOwnerId: string | null; documentAuthorId: string | null }> {
  const res = await api.request("GET", `${API_PATHS.SEARCH}?q=${encodeURIComponent(q)}`);
  assert.equal(res.status, 200, `search 必须 200: ${res.rawText.slice(0, 200)}`);
  const parsed = res.json as {
    concepts?: Array<{ name: string; owner_user_id?: string | null }>;
    documents?: Array<{ relative_path: string; author_user_id?: string | null }>;
  };
  const hit = parsed.concepts?.find((c) => c.name.includes(q));
  const doc = parsed.documents?.find((d) => d.relative_path.length > 0);
  return {
    conceptOwnerId: hit?.owner_user_id ?? null,
    documentAuthorId: doc?.author_user_id ?? null,
  };
}

/** 追加 ontology.yaml#member_source_dirs（与 m17 e2e 同惯法；须在 access_policy 落盘后执行）。 */
function appendMemberSourceDirs(
  vaultDir: string,
  entries: ReadonlyArray<{ userId: string; pathPrefix: string }>,
): void {
  const ontologyPath = path.join(vaultDir, "ontology/ontology.yaml");
  const memberDirs = [
    "member_source_dirs:",
    ...entries.flatMap((entry) => [
      `  - user_id: "${entry.userId}"`,
      `    path_prefix: "${entry.pathPrefix}"`,
    ]),
    "",
  ].join("\n");
  fs.writeFileSync(
    ontologyPath,
    `${fs.readFileSync(ontologyPath, "utf8").trimEnd()}\n${memberDirs}`,
    "utf8",
  );
}

// ---------------------------------------------------------------------------
// A 世界常量：虚构成员（苏筱/陈默/顾研）、双成员笔记与跨作者同义词元
// ---------------------------------------------------------------------------

const A_BOOTSTRAP = "e2e-m18-a-bootstrap";
const B_BOOTSTRAP = "e2e-m18-b-bootstrap";
const MEMBER_A: OrgMemberSpec = {
  ref: "emp-a-101",
  name: "苏筱",
  alias: "",
  department: "数据组",
  role: "分析师",
  username: "suxiao",
  password: "MemberAPass123!",
};
const MEMBER_B: OrgMemberSpec = {
  ref: "emp-b-102",
  name: "陈默",
  alias: "",
  department: "平台组",
  role: "工程师",
  username: "chenmo",
  password: "MemberBPass123!",
};
const STEWARD: OrgMemberSpec = {
  ref: "emp-s-103",
  name: "顾研",
  alias: "",
  department: "架构组",
  role: "域维护者",
  username: "steward",
  password: "StewardPass123!",
};

const A_DOC_A = "members/suxiao/管道笔记.md";
const A_DOC_B = "members/chenmo/结算笔记.md";
const A_MARKER_A = "管道笔记";
const A_MARKER_B = "结算笔记";
const A_CONCEPT_PENDING = "流式管道";
const A_CONCEPT_ALIAS = "流量管道";
const A_CONCEPT_CERTIFIED = "事件时钟对齐";

const A_NOTE_A = [
  "---",
  "title: 管道笔记",
  "tags:",
  "  - 架构",
  "---",
  "# 管道笔记",
  "",
  "流式管道 在事件摄入层承担缓冲与回压。",
  "",
  "事件时钟对齐 决定流式管道的窗口统计口径。",
  "",
].join("\n");

const A_NOTE_B = [
  "---",
  "title: 结算笔记",
  "tags:",
  "  - 架构",
  "---",
  "# 结算笔记",
  "",
  "流量管道 是结算侧对同一缓冲组件的俗称。",
  "事件时钟对齐 在结算侧同样约束窗口口径。",
  "",
].join("\n");

// ---------------------------------------------------------------------------
// A：剧本 21①③ 跨人发现全链 + ARE-1 只读差分 + ARE-3 HTTP vs MCP 等效
// ---------------------------------------------------------------------------

test.describe("cheeses v2.0 M18 E2E（剧本 21：跨人网络效应、截断处置与多令牌 MCP）", () => {
  test("A 剧本21①③：跨人发现双端出处 + 确认前图谱 0 渲染 + Steward 提案审批 + 边显现 + ARE-1 只读差分 + ARE-3 等效", async () => {
    test.setTimeout(180_000);
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(vault.dir, A_DOC_A, A_NOTE_A);
    writeTextFile(vault.dir, A_DOC_B, A_NOTE_B);
    const mock = await startMockLlmEndpoint();
    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: {
          CHEESES_AUTH_MODE: "required",
          CHEESES_SESSION_SECRET: "isolated-e2e-session-secret-only",
          CHEESES_BOOTSTRAP_TOKEN: A_BOOTSTRAP,
          ...buildMockAiEnvForTasks(mock, ["discovery", "clustering"]),
        },
      });
      const owner = await bootstrapOwner(server, vault, A_BOOTSTRAP);

      // 组织 + 账号（全部虚构人员）
      const members = await seedOrgMembers(owner.api, [MEMBER_A, MEMBER_B, STEWARD]);
      const memberA = members.get(MEMBER_A.ref)!;
      const memberB = members.get(MEMBER_B.ref)!;
      const steward = members.get(STEWARD.ref)!;

      await owner.api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      let tree = await fetchTreeItems(owner.api);
      const docAItem = tree.find((d) => d.relative_path === A_DOC_A);
      const docBItem = tree.find((d) => d.relative_path === A_DOC_B);
      assert.ok(docAItem && docBItem, "成员笔记必须全部入池");
      const docAId = docAItem.id;
      const docBId = docBItem.id;

      // 域 + Steward 指派 + 访问策略（云端 AI 白名单 + MCP 开放）
      const domain = await owner.api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "工程笔记", description: "M18 跨人网络效应域", color: "sky", match_tags: ["架构"] },
      );
      const domainId = domain.domain.id;
      await owner.api.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domainId),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [steward.userId] },
      );
      await owner.api.expectSuccess(
        "PATCH",
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema,
        {
          ai_processing: { allowed_dir_prefixes: ["members"] },
          mcp_exposure: { allowed_domain_ids: [domainId] },
        },
      );
      // member_source_dirs 按目录前缀锁定作者（access_policy 落盘后追加 → 重扫生效）
      appendMemberSourceDirs(vault.dir, [
        { userId: memberA.userId, pathPrefix: "members/suxiao/" },
        { userId: memberB.userId, pathPrefix: "members/chenmo/" },
      ]);
      await owner.api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const treeAfterDirs = await fetchTreeItems(owner.api);
      const docAWithAuthor = treeAfterDirs.find((d) => d.relative_path === A_DOC_A);
      const docBWithAuthor = treeAfterDirs.find((d) => d.relative_path === A_DOC_B);
      assert.ok(docAWithAuthor && docBWithAuthor, "重扫后成员笔记必须在池");
      assert.equal(docAWithAuthor.author_user_id, memberA.userId, "成员 A 文档作者必须按目录锁定");
      assert.equal(docBWithAuthor.author_user_id, memberB.userId, "成员 B 文档作者必须按目录锁定");
      tree = treeAfterDirs;
      const contentHashB = docBWithAuthor.content_hash;

      // 远端已确认概念（出处落在成员 B 文档 → 双端中的「财务/平台端」）
      const certified = await owner.api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: A_CONCEPT_CERTIFIED,
          summary: "限流统计窗口的时间对齐口径。",
          key_points: ["以事件到达时间对齐窗口"],
          domain_ids: [domainId],
          evidence: [
            {
              document_id: docBId,
              relative_path: A_DOC_B,
              content_hash: docBItem.content_hash,
              locator: "L9",
              excerpt: "事件时钟对齐 在结算侧同样约束窗口口径。",
            },
          ],
        },
      );

      // 截断/发现回包脚本：A 篇产 pending + 跨作者语义关系；B 篇产同义俗称 pending；
      // 阶段 2 跨篇归并回跨作者归并组（M18 应路由 Steward 提案，绝不直落 L1）
      mock.setResponseScript((req) => {
        const body = req.rawBody;
        if (body.includes("【跨篇同义归并候选清单】")) {
          return {
            status: 200,
            body: buildChatCompletion(
              JSON.stringify({
                clusters: [
                  {
                    primary_name: A_CONCEPT_PENDING,
                    member_names: [A_CONCEPT_ALIAS],
                    rationale: "跨作者同义俗称，需要 Steward 审阅拉齐",
                  },
                ],
              }),
            ),
          };
        }
        if (body.includes(A_MARKER_A)) {
          return {
            status: 200,
            body: buildChatCompletion(
              discoveryJson({
                concepts: [
                  {
                    name: A_CONCEPT_PENDING,
                    summary: "事件摄入层的缓冲与回压组件。",
                    locator: "L8",
                    excerpt: "流式管道 在事件摄入层承担缓冲与回压。",
                  },
                ],
                relations: [
                  {
                    source_name: A_CONCEPT_PENDING,
                    target_name: A_CONCEPT_CERTIFIED,
                    relation_type: "DEPENDS_ON",
                    rationale: "限流窗口依赖事件时钟对齐口径。",
                    locator: "L10",
                    excerpt: "事件时钟对齐 决定流式管道的窗口统计口径。",
                  },
                ],
              }),
            ),
          };
        }
        if (body.includes(A_MARKER_B)) {
          return {
            status: 200,
            body: buildChatCompletion(
              discoveryJson({
                concepts: [
                  {
                    name: A_CONCEPT_ALIAS,
                    summary: "结算侧对同一缓冲组件的俗称。",
                    locator: "L8",
                    excerpt: "流量管道 是结算侧对同一缓冲组件的俗称。",
                  },
                ],
              }),
            ),
          };
        }
        return { status: 200, body: buildChatCompletion("{}") };
      });

      // 剧本 21①：两阶段发现（一次增量跑两篇 → 阶段 2 跨人归并真实触发）
      const run = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "incremental_authorized" },
        [200],
      );
      assert.equal(run.status, "completed");
      assert.ok(run.pending_concepts_added >= 2, "两篇候选必须全部入库");
      assert.ok(run.pending_relations_added >= 1, "跨作者语义候选关系必须入库");

      // 双端作者+部门出处标注完整性（id 响应面 + 组织联表标签）
      const pendingRels = await owner.api.expectSuccess(
        "GET",
        API_PATHS.RELATIONS_PENDING,
        ListPendingRelationsResponseSchema,
      );
      const rel = pendingRels.items.find(
        (item) =>
          item.source_name === A_CONCEPT_PENDING && item.target_name === A_CONCEPT_CERTIFIED,
      );
      assert.ok(rel, "跨作者 Stage 2 语义候选关系必须存在");
      assert.equal(rel.owner_user_id, memberA.userId, "候选关系归属作者必须为成员 A（近端）");
      const relEvDoc = tree.find((d) => d.id === rel.evidence[0]?.document_id);
      assert.equal(relEvDoc?.author_user_id, memberA.userId, "关系出处文档作者必须为成员 A");
      const usersRes = await owner.api.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const labelA = disambiguationLabel(usersRes.users.find((u) => u.user_id === memberA.userId)!);
      const labelB = disambiguationLabel(usersRes.users.find((u) => u.user_id === memberB.userId)!);
      assert.equal(labelA, "苏筱（数据组 · 分析师）");
      assert.equal(labelB, "陈默（平台组 · 工程师）");
      assert.notEqual(labelA, labelB, "双端作者联表标签必须可区分");
      const targetDetail = await owner.api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(certified.concept.id),
        ConceptDetailResponseSchema,
      );
      const targetEvDoc = tree.find((d) => d.id === targetDetail.concept.evidence[0]?.document_id);
      assert.equal(
        targetEvDoc?.author_user_id,
        memberB.userId,
        "远端已确认概念出处必须落在成员 B 文档",
      );

      // 确认前图谱 0 渲染（零假边红线）：
      // fetchGraph 已断言 HTTP 200 + GraphResponseSchema 严格形态（nodes/edges 必为数组、
      // 边字段必为 source_id/target_id），此处再按契约端点字段过滤目标概念对断言不存在
      const graphBefore = await fetchGraph(owner.api);
      assert.equal(
        graphBefore.edges.some(
          (e) => e.source_id === rel.source_ref || e.target_id === rel.target_ref,
        ),
        false,
        "确认前候选关系绝不渲染进图谱",
      );

      // -----------------------------------------------------------------
      // ARE-1 只读操作差分：调用前后受保护状态（真身文件哈希集 + collab 权威表）不变。
      // M18：HTTP /mcp 网关按命名令牌鉴权（有效域 = 全局开放域 ∩ 令牌域）；令牌签发置于
      // 快照之前；差分面剔除 mcp_tokens.last_used_at 运营列，只读消费不破坏差分
      // -----------------------------------------------------------------
      const equivalenceToken = await createMcpTokenScoped(server.baseUrl, owner.api, vault, {
        name: "等效对照令牌",
        scoped_domain_ids: [domainId],
      });
      const legacyMcp = new McpHttpClient(server.baseUrl, equivalenceToken.token, vault);
      const beforeSnap = snapshotProtectedState(vault);
      for (const route of [
        API_PATHS.GRAPH,
        `${API_PATHS.CONCEPTS}?status=pending`,
        `${API_PATHS.SEARCH}?q=${encodeURIComponent(A_CONCEPT_CERTIFIED)}`,
        API_PATHS.RELATIONS_PENDING,
        API_PATHS.DOMAINS,
        API_PATHS.ORG_USERS,
        API_PATHS.DOCUMENTS_TREE,
      ]) {
        const res = await owner.api.request("GET", route);
        assert.equal(res.status, 200, `只读 ${route} 必须 200`);
      }
      const readiness = McpCheckReadinessOutputSchema.parse(
        await legacyMcp.callTool("check_readiness", {}),
      );
      assert.equal(readiness.ready, true);
      await legacyMcp.callTool("check_answerable", { question: A_CONCEPT_CERTIFIED });
      await legacyMcp.callTool("search_concepts", { query: "事件时钟" });
      await legacyMcp.callTool("get_concept", { concept_id: certified.concept.id });
      await legacyMcp.callTool("get_concept_relations", { concept_id: certified.concept.id });
      await legacyMcp.callTool("get_concept_evidence", { concept_id: certified.concept.id });
      await legacyMcp.callTool("get_source_excerpt", {
        concept_id: certified.concept.id,
        document_id: docBId,
        locator: "L9",
      });
      const afterSnap = snapshotProtectedState(vault);
      assert.equal(afterSnap.files, beforeSnap.files, "只读批次前后真身文件集合必须逐字节不变");
      const changedTables = Object.keys(afterSnap.collabByTable).filter(
        (table) => afterSnap.collabByTable[table] !== beforeSnap.collabByTable[table],
      );
      assert.deepEqual(
        changedTables,
        [],
        `只读批次前后 collab 权威表必须零变化，实际变化表: ${changedTables.join(", ")}`,
      );

      // -----------------------------------------------------------------
      // ARE-3 HTTP API vs MCP 同数据同查询等效对照
      // -----------------------------------------------------------------
      const httpDetail = await owner.api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(certified.concept.id),
        ConceptDetailResponseSchema,
      );
      const mcpConcept = (await legacyMcp.callTool("get_concept", {
        concept_id: certified.concept.id,
      })) as {
        status: string;
        concept: { id: string; name: string; aliases: string[]; summary: string };
      };
      assert.equal(mcpConcept.status, "FOUND");
      assert.equal(mcpConcept.concept.id, httpDetail.concept.id);
      assert.equal(mcpConcept.concept.name, httpDetail.concept.name);
      assert.equal(mcpConcept.concept.summary, httpDetail.concept.summary);
      assert.deepEqual(mcpConcept.concept.aliases, httpDetail.concept.aliases);
      const mcpSearch = (await legacyMcp.callTool("search_concepts", {
        query: "事件时钟",
      })) as { total: number; concepts: Array<{ id: string }> };
      assert.ok(mcpSearch.total >= 1);
      assert.ok(mcpSearch.concepts.some((c) => c.id === certified.concept.id));
      const httpSearch = await owner.api.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?q=${encodeURIComponent("事件时钟")}`,
        ListConceptsResponseSchema,
      );
      assert.ok(
        httpSearch.items.some((item) => item.id === certified.concept.id),
        "HTTP 检索与 MCP search_concepts 必须命中同一概念",
      );

      // -----------------------------------------------------------------
      // 剧本 21①③：跨作者归并 → Steward 提案（不直落 L1）→ 审批 → 关系确认 → 边显现
      // -----------------------------------------------------------------
      const stewardApi = await loginAs(server, vault, steward.username, steward.password);
      const queue = await stewardApi.expectSuccess(
        "GET",
        `${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue`,
        ListProposalsResponseSchema,
      );
      const clusterProposal = queue.items.find((p) => p.target_kind === "cluster");
      assert.ok(
        clusterProposal,
        "剧本 21 典型跨作者归并形态（primary=A 作者候选、member=B 作者候选）必须路由至 Steward 提案队列",
      );
      const proposalSerialized = JSON.stringify(clusterProposal);
      assert.ok(proposalSerialized.includes(memberA.userId), "提案必须标注作者 A");
      assert.ok(proposalSerialized.includes(memberB.userId), "提案必须标注作者 B");
      assert.ok(proposalSerialized.includes(A_CONCEPT_PENDING));
      assert.ok(proposalSerialized.includes(A_CONCEPT_ALIAS));

      const approved = await stewardApi.expectSuccess(
        "POST",
        apiPathHelpers.governanceProposalApprove(clusterProposal.proposal_id),
        ProposalActionResponseSchema,
        { comment: "跨作者同义拉齐审批" },
        [200],
      );
      assert.equal(approved.proposal.status, "approved");

      // 剧本 21③：审批/自理后图谱显式边显现（作者端点联动确认）
      const confirmed = await owner.api.expectSuccess(
        "POST",
        apiPathHelpers.relationPendingConfirm(rel.pending_rel_id),
        PendingRelationConfirmResponseSchema,
        { cascade_confirm_endpoints: true },
        [200],
      );
      const graphAfter = await fetchGraph(owner.api);
      const targetId = confirmed.relation.target_id;
      assert.equal(
        graphAfter.edges.some((e) => e.target_id === targetId || e.source_id === targetId),
        true,
        "确认后图谱必须显式渲染该语义边",
      );

      const chain = await owner.api.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      assert.equal(chain.valid, true);
    } finally {
      await server?.stop();
      await mock.stop();
      vault.cleanup();
    }
  });

  test("B ARE-4 截断运行时注入：首轮截断缩量重试成功 / 持续截断诚实失败+truncated 水位防白烧 / Wiki 截断 502", async () => {
    test.setTimeout(180_000);
    const RESIDUE = "TRUNCATED_RESIDUE_M18_E2E_never_feed_back";
    const B_DOC_RETRY = "notes/重试截断靶.md";
    const B_DOC_FAIL = "notes/持续截断靶.md";
    const B_DOC_HEALTHY = "notes/健康靶.md";
    const B_MARKER_RETRY = "重试截断靶";
    const B_MARKER_FAIL = "持续截断靶";
    const B_MARKER_HEALTHY = "健康靶";

    const noteOf = (title: string, bodyLine: string): string =>
      ["---", `title: ${title}`, "tags:", "  - 架构", "---", `# ${title}`, "", bodyLine, ""].join(
        "\n",
      );

    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      B_DOC_RETRY,
      noteOf(B_MARKER_RETRY, "重试截断靶概念 用于验证首轮截断后的缩量重试。"),
    );
    writeTextFile(
      vault.dir,
      B_DOC_FAIL,
      noteOf(B_MARKER_FAIL, "持续截断靶概念 用于验证连续截断的诚实作废与水位。"),
    );
    writeTextFile(
      vault.dir,
      B_DOC_HEALTHY,
      noteOf(B_MARKER_HEALTHY, "健康靶概念 用于对照完全健康的运行。"),
    );
    const mock = await startMockLlmEndpoint();
    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: {
          CHEESES_AUTH_MODE: "required",
          CHEESES_SESSION_SECRET: "isolated-e2e-session-secret-only",
          CHEESES_BOOTSTRAP_TOKEN: B_BOOTSTRAP,
          ...buildMockAiEnvForTasks(mock, ["discovery", "wiki"]),
        },
      });
      const owner = await bootstrapOwner(server, vault, B_BOOTSTRAP);
      await owner.api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const tree = await fetchTreeItems(owner.api);
      const retryDocId = tree.find((d) => d.relative_path === B_DOC_RETRY)!.id;
      const failDocId = tree.find((d) => d.relative_path === B_DOC_FAIL)!.id;
      const healthyDocId = tree.find((d) => d.relative_path === B_DOC_HEALTHY)!.id;
      const failDocHash = tree.find((d) => d.relative_path === B_DOC_FAIL)!.content_hash;
      await owner.api.expectSuccess(
        "PATCH",
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema,
        { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      );

      // Wiki 截断靶：已确认概念（Wiki 槽位请求以概念名标记识别）
      const wikiConcept = await owner.api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "Wiki截断靶概念",
          summary: "用于验证 Wiki 起草截断 502 的对照概念。",
          key_points: ["截断必须显式报错"],
        },
      );

      // ARE-4：LLM 客户端层运行时注入——mock 端点按「出域块内容标记」回注 finish_reason=length。
      // 按「含概念承载行的块」计数（同一文档可能切多块，其余块统一回空提案，保证断言精确）。
      const KEY_RETRY_LINE = "重试截断靶概念 用于验证首轮截断后的缩量重试。";
      const KEY_FAIL_LINE = "持续截断靶概念 用于验证连续截断的诚实作废与水位。";
      const KEY_HEALTHY_LINE = "健康靶概念 用于对照完全健康的运行。";
      const attemptCounters = new Map<string, number>();
      const bump = (key: string): number => {
        const next = (attemptCounters.get(key) ?? 0) + 1;
        attemptCounters.set(key, next);
        return next;
      };
      const goodRetry = discoveryJson({
        concepts: [
          {
            name: "重试截断靶概念",
            summary: "首轮截断后缩量重试成功的对照候选。",
            locator: "L8",
            excerpt: KEY_RETRY_LINE,
          },
        ],
      });
      const truncatedDiscovery = `${goodRetry.slice(0, goodRetry.length - 30)}${RESIDUE}`;
      mock.setResponseScript((req) => {
        const body = req.rawBody;
        if (body.includes("Wiki截断靶概念")) {
          return {
            status: 200,
            body: chatCompletionWith(`## 综述草稿开头（被截断）${RESIDUE}`, "length"),
          };
        }
        if (body.includes(KEY_RETRY_LINE)) {
          const attempt = bump(KEY_RETRY_LINE);
          return attempt === 1
            ? { status: 200, body: chatCompletionWith(truncatedDiscovery, "length") }
            : { status: 200, body: buildChatCompletion(goodRetry) };
        }
        if (body.includes(KEY_FAIL_LINE)) {
          return { status: 200, body: chatCompletionWith(truncatedDiscovery, "length") };
        }
        if (body.includes(KEY_HEALTHY_LINE)) {
          return {
            status: 200,
            body: buildChatCompletion(
              discoveryJson({
                concepts: [
                  {
                    name: "健康靶概念",
                    summary: "完全健康运行的对照候选。",
                    locator: "L8",
                    excerpt: KEY_HEALTHY_LINE,
                  },
                ],
              }),
            ),
          };
        }
        return { status: 200, body: buildChatCompletion("{}") };
      });

      // ① 首轮截断 → 缩量重试成功：不回喂残文、不静默
      const retryRun = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "document", document_id: retryDocId },
        [200],
      );
      assert.equal(retryRun.status, "completed");
      const retryRequests = countMockRequests(mock.requests, KEY_RETRY_LINE);
      assert.equal(retryRequests.length, 2, "首轮截断后必须恰好缩量重试 1 次");
      const firstRetryReq = retryRequests[0];
      const secondRetryReq = retryRequests[1];
      assert.ok(firstRetryReq && secondRetryReq, "截断重试必须产生两次 mock 请求");
      assert.ok(!secondRetryReq.rawBody.includes(RESIDUE), "缩量重试请求绝不回喂首轮截断残文");
      assert.ok(
        secondRetryReq.rawBody.length < firstRetryReq.rawBody.length,
        "缩量重试请求面必须严格变小",
      );
      assert.ok(
        retryRun.incomplete_batches !== undefined,
        "incomplete_batches 必须显式输出（0 也显式）",
      );
      // 口径与 Server 实测一致：两桶 =「补齐成功」+「缩量重试仍截断作废」；
      // 截断缩量重试【成功】（reduced_retry）不入两桶 → 0；可见性由 llm_call 审计承担
      assert.equal(retryRun.incomplete_batches, 0);

      // ② 持续截断 → 诚实判块失败 + truncated 水位不推进完成态
      const failRun = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "document", document_id: failDocId },
        [200],
      );
      assert.equal(failRun.status, "failed");
      const failRequests = countMockRequests(mock.requests, KEY_FAIL_LINE);
      // 缩量重试拓扑有界（整块 + 拆半子块），绝不无限重试
      assert.ok(
        failRequests.length >= 2 && failRequests.length <= 6,
        `持续截断必须恰走 1 轮缩量重试（有界），实际 ${failRequests.length} 次出网`,
      );
      const indexDb = openIndexSqliteReadOnly(vault.dir);
      let watermark = "";
      try {
        const row = indexDb
          .prepare(
            "SELECT doc_hashes_json FROM ai_runs WHERE task_type = 'discovery' ORDER BY rowid DESC LIMIT 1",
          )
          .get() as { doc_hashes_json: string } | undefined;
        const hashes = JSON.parse((row?.doc_hashes_json ?? "{}") as string) as Record<
          string,
          string
        >;
        watermark = hashes[failDocId] ?? "";
      } finally {
        indexDb.close();
      }
      assert.ok(
        watermark.startsWith("truncated:"),
        `截断失败必须记录 truncated:* 第 4 态水位，实际 ${watermark}`,
      );
      assert.ok(watermark.includes(failDocHash), "水位必须携带 content_hash");
      assert.notEqual(watermark, failDocHash, "截断绝不推进文档完成水位");

      // ④ 完全健康运行：incomplete_batches 显式为 0。
      // 严禁加 force：force 会置空基线，把失败 run 记下的 truncated 水位从下一轮
      // 基线链中抹掉（scope=document 运行只携带自身文档水位），导致 ③ 防白烧失真；
      // 健康文档本就是 pending，非 force 即可正常入选。
      const healthyRun = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "document", document_id: healthyDocId },
        [200],
      );
      assert.equal(healthyRun.status, "completed");
      assert.notEqual(healthyRun.incomplete_batches, undefined, "0 也必须显式");
      assert.equal(healthyRun.incomplete_batches, 0);

      // ⑤ Wiki 截断 → 502 AI_OUTPUT_TRUNCATED
      await owner.api.expectError(
        "POST",
        API_PATHS.AI_WIKI_DRAFT,
        502,
        { concept_id: wikiConcept.concept.id },
        "AI_OUTPUT_TRUNCATED",
      );

      // ③ 重发防白烧：不 force 的增量复跑绝不重复出网（truncated 水位锁定截断态）。
      const callsBeforeRerun = countMockRequests(mock.requests, KEY_FAIL_LINE).length;
      const rerun = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "document", document_id: failDocId },
        [200],
      );
      assert.equal(
        countMockRequests(mock.requests, KEY_FAIL_LINE).length,
        callsBeforeRerun,
        "truncated 水位锁定后不得重复白烧出网",
      );
      assert.equal(rerun.pending_concepts_added, 0);
    } finally {
      await server?.stop();
      await mock.stop();
      vault.cleanup();
    }
  });

  test("C 剧本21②④ + AC-R19-01：同名异人消歧三位置 id 面 + 多令牌域子集隔离与吊销即时失效", async () => {
    test.setTimeout(180_000);
    const C_BOOTSTRAP = "e2e-m18-c-bootstrap";
    // 虚构同名人员：李明·研发部·架构师 vs 李明·财务部·会计（非任何真实人物）
    const LM_RD = {
      ref: "emp-c-201",
      name: "李明",
      alias: "大明",
      department: "研发部",
      role: "架构师",
      username: "liming-rd",
      password: "LimingRdPass123!",
    };
    const LM_FIN = {
      ref: "emp-c-202",
      name: "李明",
      alias: "",
      department: "财务部",
      role: "会计",
      username: "liming-fin",
      password: "LimingFinPass123!",
    };
    const RD_DOC = "members/liming-rd/研发口径笔记.md";
    const FIN_DOC = "members/liming-fin/财务口径笔记.md";
    const noteOf = (title: string, lines: string[]): string =>
      ["---", `title: ${title}`, "tags:", "  - 架构", "---", `# ${title}`, "", ...lines, ""].join(
        "\n",
      );

    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      RD_DOC,
      noteOf("研发口径笔记", [
        "研发口径手册 记录 [[结算口径手册]] 的工程口径。",
        "结算引擎 以 RD-8801 流水为对账基准。",
      ]),
    );
    writeTextFile(
      vault.dir,
      FIN_DOC,
      noteOf("财务口径笔记", [
        "财务口径手册 记录 [[对账口径手册]] 的会计口径。",
        "对账引擎 每日核销 FIN-2209 台账。",
      ]),
    );
    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: {
          CHEESES_AUTH_MODE: "required",
          CHEESES_SESSION_SECRET: "isolated-e2e-session-secret-only",
          CHEESES_BOOTSTRAP_TOKEN: C_BOOTSTRAP,
        },
      });
      const owner = await bootstrapOwner(server, vault, C_BOOTSTRAP);
      const members = await seedOrgMembers(owner.api, [LM_RD, LM_FIN]);
      const lmRd = members.get(LM_RD.ref)!;
      const lmFin = members.get(LM_FIN.ref)!;

      // access_policy 落盘 ontology.yaml → 追加 member_source_dirs → 重扫生效（作者锁定）
      await owner.api.expectSuccess(
        "PATCH",
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema,
        { ai_processing: { allowed_dir_prefixes: ["members"] } },
      );
      appendMemberSourceDirs(vault.dir, [
        { userId: lmRd.userId, pathPrefix: "members/liming-rd/" },
        { userId: lmFin.userId, pathPrefix: "members/liming-fin/" },
      ]);
      await owner.api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const tree = await fetchTreeItems(owner.api);
      const rdDoc = tree.find((d) => d.relative_path === RD_DOC)!;
      const finDoc = tree.find((d) => d.relative_path === FIN_DOC)!;
      assert.equal(rdDoc.author_user_id, lmRd.userId);
      assert.equal(finDoc.author_user_id, lmFin.userId);

      // ---- 剧本 21②：检索/划词/候选三位置的同名异人消歧 id 面（100% 命中）----
      let positions = 0;
      const judge = (label: string, actual: unknown, expected: unknown): void => {
        positions += 1;
        assert.equal(actual, expected, `${label} 消歧 id 面命中失败`);
      };

      // 候选位置：wikilink pending 按作者隔离且 owner id 正确
      const pendings = await owner.api.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?status=pending`,
        ListConceptsResponseSchema,
      );
      const pendingRd = pendings.items.find((item) => item.name === "结算口径手册");
      const pendingFin = pendings.items.find((item) => item.name === "对账口径手册");
      assert.ok(pendingRd && pendingFin, "两篇 wikilink 候选必须入池");
      judge("候选[结算口径手册]作者", pendingRd.owner_user_id ?? null, lmRd.userId);
      judge("候选[对账口径手册]作者", pendingFin.owner_user_id ?? null, lmFin.userId);

      // 检索位置：概念命中 owner_user_id + 文档命中 author_user_id
      const searchRd = await searchDisambiguationFace(owner.api, "结算口径手册");
      judge("检索[结算口径手册]概念作者", searchRd.conceptOwnerId ?? null, lmRd.userId);
      judge("检索[结算口径手册]文档作者", searchRd.documentAuthorId ?? null, lmRd.userId);
      const searchFin = await searchDisambiguationFace(owner.api, "对账口径手册");
      judge("检索[对账口径手册]概念作者", searchFin.conceptOwnerId ?? null, lmFin.userId);
      judge("检索[对账口径手册]文档作者", searchFin.documentAuthorId ?? null, lmFin.userId);

      // 划词位置：1 击暂存按证据文档作者归属
      const stashRd = await owner.api.request("POST", API_PATHS.CONCEPTS_PENDING, {
        name: "划词研发靶",
        evidence: {
          document_id: rdDoc.id,
          relative_path: RD_DOC,
          content_hash: rdDoc.content_hash,
          locator: "L8",
          excerpt: "研发口径手册 记录 [[结算口径手册]] 的工程口径。",
        },
      });
      assert.equal(stashRd.status, 200);
      judge(
        "划词[划词研发靶]作者",
        (stashRd.json as { pending?: { owner_user_id?: string | null } }).pending?.owner_user_id ??
          null,
        lmRd.userId,
      );
      const stashFin = await owner.api.request("POST", API_PATHS.CONCEPTS_PENDING, {
        name: "划词财务靶",
        evidence: {
          document_id: finDoc.id,
          relative_path: FIN_DOC,
          content_hash: finDoc.content_hash,
          locator: "L8",
          excerpt: "财务口径手册 记录 [[对账口径手册]] 的会计口径。",
        },
      });
      assert.equal(stashFin.status, 200);
      judge(
        "划词[划词财务靶]作者",
        (stashFin.json as { pending?: { owner_user_id?: string | null } }).pending?.owner_user_id ??
          null,
        lmFin.userId,
      );

      // 组织联表标签（前端渲染单源口径）：同名两部门标签可区分且格式精确
      const usersRes = await owner.api.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      assert.equal(
        disambiguationLabel(usersRes.users.find((u) => u.user_id === lmRd.userId)!),
        "李明（研发部 · 架构师）",
      );
      assert.equal(
        disambiguationLabel(usersRes.users.find((u) => u.user_id === lmFin.userId)!),
        "李明（财务部 · 会计）",
      );
      assert.ok(positions >= 6, `消歧三位置断言必须覆盖 ≥6 处，实际 ${positions}`);
      assert.ok(true, `消歧命中率 ${positions}/${positions} = 100%`);

      // ---- 剧本 21④ / AC-R19-01：多令牌域子集隔离 ----
      // 落地门：多令牌管理路由未挂时显式失败注明待汇合对象（绝不静默 404 假象）
      const tokenRouteProbe = await owner.api.request("GET", API_PATHS.MCP_TOKENS);
      assert.notEqual(
        tokenRouteProbe.status,
        404,
        "MCP 多令牌路由未就绪（GET /api/mcp/tokens 404）——待 Agent-Server 落地 routes/mcp-tokens.ts 后运行本段",
      );
      const domainRd = await owner.api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        {
          name: "研发域",
          description: "研发域（多令牌隔离对照）",
          color: "sky",
          linked_doc_ids: [rdDoc.id],
        },
      );
      const domainFin = await owner.api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        {
          name: "财务域",
          description: "财务域（多令牌隔离对照）",
          color: "amber",
          linked_doc_ids: [finDoc.id],
        },
      );
      const domainRdId = domainRd.domain.id;
      const domainFinId = domainFin.domain.id;
      await owner.api.expectSuccess(
        "PATCH",
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema,
        { mcp_exposure: { allowed_domain_ids: [domainRdId, domainFinId] } },
      );
      const conceptRd = await owner.api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "结算引擎",
          summary: "研发域流水对账基准。",
          key_points: ["RD-8801 基准"],
          domain_ids: [domainRdId],
          evidence: [
            {
              document_id: rdDoc.id,
              relative_path: RD_DOC,
              content_hash: rdDoc.content_hash,
              locator: "L9",
              excerpt: "结算引擎 以 RD-8801 流水为对账基准。",
            },
          ],
        },
      );
      const conceptFin = await owner.api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "对账引擎",
          summary: "财务域每日核销。",
          key_points: ["FIN-2209 台账"],
          domain_ids: [domainFinId],
          evidence: [
            {
              document_id: finDoc.id,
              relative_path: FIN_DOC,
              content_hash: finDoc.content_hash,
              locator: "L9",
              excerpt: "对账引擎 每日核销 FIN-2209 台账。",
            },
          ],
        },
      );

      const tokenRdRes = await createMcpTokenScoped(server.baseUrl, owner.api, vault, {
        name: "研发域只读令牌",
        scoped_domain_ids: [domainRdId],
      });
      const tokenFinRes = await createMcpTokenScoped(server.baseUrl, owner.api, vault, {
        name: "财务域只读令牌",
        scoped_domain_ids: [domainFinId],
      });
      assert.notEqual(tokenRdRes.token, tokenFinRes.token, "两枚令牌明文必须互相独立");
      const listRes = await owner.api.expectSuccess(
        "GET",
        API_PATHS.MCP_TOKENS,
        McpTokenListResponseSchema,
      );
      assert.equal(listRes.tokens.length, 2);
      const listRaw = JSON.stringify(listRes);
      assert.ok(!listRaw.includes(tokenRdRes.token), "列表响应严禁泄露令牌明文");
      assert.ok(!listRaw.includes(tokenFinRes.token), "列表响应严禁泄露令牌明文");

      const mcpRd = new McpHttpClient(server.baseUrl, tokenRdRes.token, vault);
      const mcpFin = new McpHttpClient(server.baseUrl, tokenFinRes.token, vault);

      // 互相不可见：研发域令牌查财务域概念 → total 0 + 逐字节 NOT_FOUND
      const rdSeeFin = (await mcpRd.callTool("search_concepts", {
        query: "对账引擎",
      })) as { total: number; concepts: unknown[] };
      assert.equal(rdSeeFin.total, 0, "跨域检索 total 必须 0 泄露");
      assert.equal(rdSeeFin.concepts.length, 0);
      assertMcpNotFound(
        await mcpRd.callTool("get_concept", { concept_id: conceptFin.concept.id }),
        "研发域令牌 get_concept(财务域概念)",
      );
      const rdAnswerable = McpCheckAnswerableOutputSchema.parse(
        await mcpRd.callTool("check_answerable", { question: "对账引擎" }),
      );
      assert.equal(rdAnswerable.status, "uncovered", "跨域可答性必须未覆盖且不泄露");
      // 反向同理
      const finSeeRd = (await mcpFin.callTool("search_concepts", {
        query: "结算引擎",
      })) as { total: number };
      assert.equal(finSeeRd.total, 0);
      assertMcpNotFound(
        await mcpFin.callTool("get_concept", { concept_id: conceptRd.concept.id }),
        "财务域令牌 get_concept(研发域概念)",
      );
      // 本域可见
      const rdSeeRd = (await mcpRd.callTool("search_concepts", {
        query: "结算引擎",
      })) as { total: number; concepts: Array<{ id: string }> };
      assert.equal(rdSeeRd.total, 1);
      assert.equal(rdSeeRd.concepts[0]?.id, conceptRd.concept.id);

      // 非 Owner 管理端点 403
      const contributor = await loginAs(server, vault, LM_RD.username, LM_RD.password);
      await contributor.expectError("GET", API_PATHS.MCP_TOKENS, 403);
      await contributor.expectError("POST", API_PATHS.MCP_TOKENS, 403, {
        name: "越权令牌",
        scoped_domain_ids: [domainRdId],
      });
      await contributor.expectError(
        "DELETE",
        apiPathHelpers.mcpTokenById(tokenRdRes.info.token_id),
        403,
      );

      // Server 对接注记（M18 收口）：HTTP 网关只认多令牌表——legacy 本机令牌
      //（connection-info stdio 向下兼容面）打 HTTP /mcp 恒 401 严拒
      const legacyInfoC = await fetchConnectionInfo(server.baseUrl, owner.api, vault);
      const legacyTokenC = String(legacyInfoC.stdio_config.env.CHEESES_MCP_BEARER_TOKEN ?? "");
      assert.match(legacyTokenC, /^[0-9a-f]{64}$/, "legacy 本机令牌必须为 64 位 hex");
      const legacyGateway = await fetch(`${server.baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${legacyTokenC}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-legacy", version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(
        legacyGateway.status,
        401,
        `legacy 本机令牌打 HTTP /mcp 网关必须 401（网关只认多令牌表），实际 ${legacyGateway.status}`,
      );

      // 吊销即时失效：财务域令牌吊销后 /mcp 立即 401，研发域令牌不受影响
      const revoke = await owner.api.expectSuccess(
        "DELETE",
        apiPathHelpers.mcpTokenById(tokenFinRes.info.token_id),
        McpTokenRevokeResponseSchema,
        undefined,
        [200],
      );
      assert.equal(revoke.revoked, true);
      const staleFin = await fetch(`${server.baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenFinRes.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-stale", version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(staleFin.status, 401, "已吊销令牌访问 /mcp 必须 401 严拒不降级");
      const rdStillOk = (await mcpRd.callTool("check_readiness", {})) as { ready: boolean };
      assert.equal(rdStillOk.ready, true, "未吊销令牌不受其他令牌吊销影响");
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });

  test("D ARE-2 + 并发写压测：重复暂存幂等 / 并发重复确认恰好一次 / 批量确认重试零重复副作用 / 409 一键转提案与并发重复审批", async () => {
    test.setTimeout(180_000);
    const D_BOOTSTRAP = "e2e-m18-d-bootstrap";
    const D_STEWARD: OrgMemberSpec = {
      ref: "emp-d-301",
      name: "卫宁",
      alias: "",
      department: "质量组",
      role: "域维护者",
      username: "weining",
      password: "StewardDPass123!",
    };

    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    let server: IsolatedServerHandle | undefined;
    let stressMock: MockLlmEndpoint | undefined;
    try {
      stressMock = await startMockLlmEndpoint();
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: {
          CHEESES_AUTH_MODE: "required",
          CHEESES_SESSION_SECRET: "isolated-e2e-session-secret-only",
          CHEESES_BOOTSTRAP_TOKEN: D_BOOTSTRAP,
          ...buildMockAiEnvForTasks(stressMock, ["discovery"]),
        },
      });
      const owner = await bootstrapOwner(server, vault, D_BOOTSTRAP);
      const members = await seedOrgMembers(owner.api, [D_STEWARD]);
      const steward = members.get(D_STEWARD.ref)!;
      const stewardApi = await loginAs(server, vault, steward.username, steward.password);

      const domain = await owner.api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "压测域", description: "M18 并发写压测域", color: "sky" },
      );
      await owner.api.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domain.domain.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [steward.userId] },
      );
      const concept = await owner.api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "压测靶概念",
          summary: "并发写压测的基线概念。",
          key_points: ["基线要点"],
          domain_ids: [domain.domain.id],
        },
      );

      // 划词暂存压测需要真实在池文档（404 防伪造出处红线）
      writeTextFile(
        vault.dir,
        "notes/手动压测.md",
        "并发重复暂存压测夹具行（虚构）。\n批量确认压测夹具行（虚构）。\n",
      );
      await owner.api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const stressTree = await fetchTreeItems(owner.api);
      const stressDoc = stressTree.find((d) => d.relative_path === "notes/手动压测.md");
      assert.ok(stressDoc, "压测夹具文档必须入池");

      const conceptFileCount = (): number => {
        const dir = path.join(vault.dir, "concepts");
        if (!fs.existsSync(dir)) {
          return 0;
        }
        return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).length;
      };

      // ① 重复提交（划词暂存）×6 并发 → 幂等：零重复 pending 行
      const stashFutures = Array.from({ length: 6 }, () =>
        owner.api.request("POST", API_PATHS.CONCEPTS_PENDING, {
          name: "幂等靶候选",
          evidence: {
            document_id: stressDoc.id,
            relative_path: "notes/手动压测.md",
            content_hash: stressDoc.content_hash,
            locator: "L1",
            excerpt: "并发重复暂存压测夹具行（虚构）。",
          },
        }),
      );
      const stashResults = await Promise.all(stashFutures);
      for (const res of stashResults) {
        assert.equal(res.status, 200, `重复暂存必须幂等 200: ${res.rawText.slice(0, 200)}`);
      }
      const stashList = await owner.api.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?status=pending&q=${encodeURIComponent("幂等靶候选")}`,
        ListConceptsResponseSchema,
      );
      assert.equal(
        stashList.items.filter((item) => item.name === "幂等靶候选").length,
        1,
        "重复暂存必须恰好一条 pending（零重复副作用）",
      );

      // ② 并发重复确认 ×5 → 恰好一次成功、一次落盘
      const pendingKey = stashList.items.find((item) => item.name === "幂等靶候选")!.id;
      const filesBeforeConfirm = conceptFileCount();
      const confirmFutures = Array.from({ length: 5 }, () =>
        owner.api.request("POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: pendingKey,
          name: "幂等靶候选",
          summary: "并发重复确认压测概念。",
          key_points: ["恰好一次落盘"],
        }),
      );
      const confirmResults = await Promise.all(confirmFutures);
      const okConfirms = confirmResults.filter((r) => r.status === 200 || r.status === 201);
      const rejectedConfirms = confirmResults.filter((r) => [409, 404, 422].includes(r.status));
      assert.equal(
        okConfirms.length,
        1,
        `并发重复确认必须恰好一次成功，实际 ${confirmResults.map((r) => r.status).join(",")}`,
      );
      assert.equal(rejectedConfirms.length, 4, "其余重复确认必须 409/404/422 严拒");
      assert.equal(
        conceptFileCount(),
        filesBeforeConfirm + 1,
        "并发重复确认必须恰好新增 1 个概念页（零重复副作用）",
      );

      // ③ 批量确认带重试注入（同 keys 并发提交两次）→ 每条恰好确认一次。
      // 批量确认要求候选 ready_to_confirm（简介非空），故经 LLM 发现夹具产出 3 个带草稿候选
      stressMock.setResponseScript((req) => {
        if (req.rawBody.includes("手动压测")) {
          return {
            status: 200,
            body: buildChatCompletion(
              JSON.stringify({
                concepts: ["甲", "乙", "丙"].map((suffix) => ({
                  name: `批量压测${suffix}`,
                  summary: `批量确认压测候选${suffix}（带草稿简介）。`,
                  key_points: [`${suffix} 要点`],
                  properties: {},
                  evidence: [{ locator: "L2", excerpt: "批量确认压测夹具行（虚构）。" }],
                })),
                relations: [],
                clusters: [],
              }),
            ),
          };
        }
        return { status: 200, body: buildChatCompletion("{}") };
      });
      const batchDiscovery = await owner.api.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "document", document_id: stressDoc.id },
        [200],
      );
      assert.equal(batchDiscovery.status, "completed");
      const pendingsAfterDiscovery = await owner.api.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?status=pending`,
        ListConceptsResponseSchema,
      );
      const batchKeys = ["批量压测甲", "批量压测乙", "批量压测丙"].map((name) => {
        const item = pendingsAfterDiscovery.items.find((candidate) => candidate.name === name);
        assert.ok(item, `LLM 发现必须产出 ${name} 候选`);
        return item.id;
      });
      const filesBeforeBatch = conceptFileCount();
      const batchFutures = [0, 1].map(() =>
        owner.api.request("POST", API_PATHS.CONCEPTS_BATCH_CONFIRM, { pending_keys: batchKeys }),
      );
      const batchResults = await Promise.all(batchFutures);
      const confirmedPerKey = new Map<string, number>();
      for (const res of batchResults) {
        assert.equal(res.status, 200, `批量确认必须 200: ${res.rawText.slice(0, 200)}`);
        const body = res.json as { confirmed?: Array<{ pending_key: string }> };
        for (const item of body.confirmed ?? []) {
          confirmedPerKey.set(item.pending_key, (confirmedPerKey.get(item.pending_key) ?? 0) + 1);
        }
      }
      assert.deepEqual(
        [...confirmedPerKey.keys()].sort(),
        [...batchKeys].sort(),
        "带重试的批量确认必须覆盖全部 keys",
      );
      for (const [key, count] of confirmedPerKey) {
        assert.equal(count, 1, `批量确认重试注入下 ${key} 必须恰好确认一次，实际 ${count}`);
      }
      assert.equal(conceptFileCount(), filesBeforeBatch + 3, "批量确认零重复落盘");

      // ④ 同字段并发 409 冲突 + 一键转提案 API 闭环 + 并发重复审批恰好一次生效
      const baseDetail = await stewardApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(concept.concept.id),
        ConceptDetailResponseSchema,
      );
      const baseSha = baseDetail.file_sha256;
      const patchBody = (summary: string): unknown => ({
        name: baseDetail.concept.name,
        aliases: baseDetail.concept.aliases,
        summary,
        key_points: baseDetail.concept.key_points,
        tags: baseDetail.concept.tags,
        expected_file_sha256: baseSha,
      });
      const [ownerPatch, stewardPatch] = await Promise.all([
        owner.api.request(
          "PATCH",
          apiPathHelpers.conceptById(concept.concept.id),
          patchBody("Owner 并发简介"),
        ),
        stewardApi.request(
          "PATCH",
          apiPathHelpers.conceptById(concept.concept.id),
          patchBody("Steward 并发简介"),
        ),
      ]);
      const statuses = [ownerPatch.status, stewardPatch.status].sort((a, b) => a - b);
      assert.deepEqual(
        statuses,
        [200, 409],
        `同字段并发必须一胜一 409，实际 ${ownerPatch.status}/${stewardPatch.status}`,
      );
      const loser = ownerPatch.status === 409 ? ownerPatch : stewardPatch;
      const loserEnvelope = ApiErrorEnvelopeSchema.safeParse(loser.json);
      assert.ok(loserEnvelope.success, "409 必须返回统一错误信封");
      const conflictFields =
        (loserEnvelope.data.error as { conflict_fields?: string[] }).conflict_fields ??
        loserEnvelope.data.error.details?.map((d) => d.field).filter(Boolean) ??
        [];
      assert.ok(
        conflictFields.includes("summary"),
        `409 冲突明细必须含 summary，实际 ${JSON.stringify(conflictFields)}`,
      );

      const proposalBody = {
        target_kind: "concept",
        target_id: concept.concept.id,
        action_id: "concept.update",
        // 一键转提案以冲突后最新落盘指纹为基线（基线过期会被 EC-19 superseded 拒写盘）
        base_file_sha256: (
          await owner.api.expectSuccess(
            "GET",
            apiPathHelpers.conceptById(concept.concept.id),
            ConceptDetailResponseSchema,
          )
        ).file_sha256,
        patch_payload: { summary: "冲突转提案落盘简介" },
        conflict_fields: ["summary"],
        comment: "一键转提案（并发同字段冲突压测）",
      };
      const proposalSubmitter = loser === ownerPatch ? owner.api : stewardApi;
      const proposalRes = await proposalSubmitter.request(
        "POST",
        API_PATHS.GOVERNANCE_PROPOSALS,
        proposalBody,
      );
      // 一键转提案受理状态：Server 实测 200 受理（ProposalQueued 亦兼容 202），断言宽松受理
      assert.ok(
        [200, 202].includes(proposalRes.status),
        `冲突转提案必须 200/202 受理: ${proposalRes.rawText.slice(0, 200)}`,
      );
      const queuedProposal = (
        proposalRes.json as {
          proposal?: { proposal_id: string; status: string };
        }
      ).proposal;
      assert.ok(queuedProposal, "转提案响应必须携带 proposal");
      assert.equal(queuedProposal.status, "pending");

      // 并发重复审批 ×2 → 恰好一次生效
      const approveFutures = [0, 1].map(() =>
        stewardApi.request(
          "POST",
          apiPathHelpers.governanceProposalApprove(queuedProposal.proposal_id),
          { comment: "并发重复审批压测" },
        ),
      );
      const approveResults = await Promise.all(approveFutures);
      const okApproves = approveResults.filter((r) => r.status === 200);
      const rejectedApproves = approveResults.filter((r) => [409, 422, 400].includes(r.status));
      assert.equal(okApproves.length, 1, "并发重复审批必须恰好一次生效");
      assert.equal(rejectedApproves.length, 1, "重复审批必须 409/422 严拒");
      const finalDetail = await owner.api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(concept.concept.id),
        ConceptDetailResponseSchema,
      );
      assert.equal(finalDetail.concept.summary, "冲突转提案落盘简介", "审批效果必须恰好落盘一次");

      const chain = await owner.api.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      assert.equal(chain.valid, true, "压测全程写动作必须保持哈希链完整");
    } finally {
      await server?.stop();
      await stressMock?.stop();
      vault.cleanup();
    }
  });

  test("E 浅/深双主题实拍：McpTokensCard 一次性明文态 / CrossUserClusterCard / 消歧展示位 / incomplete_batches 警告态", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
    const SHOT_DIR = path.join(REPO_ROOT, "test-results", "m18-theme-shots");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const E_BOOTSTRAP = "e2e-m18-e-bootstrap";

    // 造数：复用 A 世界的跨人网络效应数据面（跨作者归并提案 + pending 关系双端出处 + 成员消歧）
    const mock = await startMockLlmEndpoint();
    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      extraEnv: {
        CHEESES_AUTH_MODE: "required",
        CHEESES_SESSION_SECRET: "isolated-e2e-session-secret-only",
        CHEESES_BOOTSTRAP_TOKEN: E_BOOTSTRAP,
        ...buildMockAiEnvForTasks(mock, ["discovery", "clustering"]),
      },
      prepareVault: (vaultDir) => {
        writeTextFile(vaultDir, A_DOC_A, A_NOTE_A);
        writeTextFile(vaultDir, A_DOC_B, A_NOTE_B);
      },
    });
    let domainId = "";
    try {
      const ownerApi = new ApiClient(stack.apiBaseUrl, stack.vault);
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: E_BOOTSTRAP,
          username: "owner",
          password: OWNER_PASSWORD,
          name: "主理人",
          email: "owner@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );
      const members = await seedOrgMembers(ownerApi, [MEMBER_A, MEMBER_B, STEWARD]);
      const steward = members.get(STEWARD.ref)!;
      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const tree = await fetchTreeItems(ownerApi);
      const docAItem = tree.find((d) => d.relative_path === A_DOC_A)!;
      const docBItem = tree.find((d) => d.relative_path === A_DOC_B)!;
      const domain = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "工程笔记", description: "M18 实拍域", color: "sky", match_tags: ["架构"] },
      );
      domainId = domain.domain.id;
      await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domainId),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [steward.userId] },
      );
      await ownerApi.expectSuccess(
        "PATCH",
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema,
        {
          ai_processing: { allowed_dir_prefixes: ["members"] },
          mcp_exposure: { allowed_domain_ids: [domainId] },
        },
      );
      // member_source_dirs 锁定成员作者（消歧标签与跨人提案依赖作者归属）
      appendMemberSourceDirs(stack.vault.dir, [
        { userId: members.get(MEMBER_A.ref)!.userId, pathPrefix: "members/suxiao/" },
        { userId: members.get(MEMBER_B.ref)!.userId, pathPrefix: "members/chenmo/" },
      ]);
      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const treeWithAuthors = await fetchTreeItems(ownerApi);
      const docAWithAuthor = treeWithAuthors.find((d) => d.relative_path === A_DOC_A)!;
      const docBWithAuthor = treeWithAuthors.find((d) => d.relative_path === A_DOC_B)!;
      expect(docAWithAuthor.author_user_id).toBe(members.get(MEMBER_A.ref)!.userId);
      expect(docBWithAuthor.author_user_id).toBe(members.get(MEMBER_B.ref)!.userId);
      await ownerApi.expectSuccess("POST", API_PATHS.CONCEPTS, ConceptWriteResponseSchema, {
        name: A_CONCEPT_CERTIFIED,
        summary: "限流统计窗口的时间对齐口径。",
        key_points: ["以事件到达时间对齐窗口"],
        domain_ids: [domainId],
        evidence: [
          {
            document_id: docBWithAuthor.id,
            relative_path: A_DOC_B,
            content_hash: docBWithAuthor.content_hash,
            locator: "L9",
            excerpt: "事件时钟对齐 在结算侧同样约束窗口口径。",
          },
        ],
      });
      // 持续截断靶（产生 incomplete_batches >= 1 的可观测警告态）：整块持续截断
      writeTextFile(
        stack.vault.dir,
        "members/suxiao/截断靶笔记.md",
        [
          "---",
          "title: 截断靶笔记",
          "tags:",
          "  - 架构",
          "---",
          "# 截断靶笔记",
          "",
          "截断靶概念 用于产生 incomplete_batches 警告态。",
          "",
        ].join("\n"),
      );
      const E_KEY_TRUNC_LINE = "截断靶概念 用于产生 incomplete_batches 警告态。";
      // 截断靶写入后必须重扫入池（增量范围按派生索引池解析）
      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const truncDocItem = (await fetchTreeItems(ownerApi)).find(
        (d) => d.relative_path === "members/suxiao/截断靶笔记.md",
      );
      assert.ok(truncDocItem, "截断靶笔记必须入池");
      // 与 A 相同的发现/归并脚本（跨作者归并 → Steward 提案；pending 关系带双端出处）
      mock.setResponseScript((req) => {
        if (req.rawBody.includes(E_KEY_TRUNC_LINE)) {
          return { status: 200, body: chatCompletionWith('{"concepts":[{"n', "length") };
        }
        const body = req.rawBody;
        if (body.includes("【跨篇同义归并候选清单】")) {
          return {
            status: 200,
            body: buildChatCompletion(
              JSON.stringify({
                clusters: [
                  {
                    // E 段采用「成员跨双作者」形态（collectCrossAuthorSynonymClusters
                    // 当前可识别口径；典型 primary-cross 形态缺陷由 A 段 DEF-2 复现）
                    primary_name: A_CONCEPT_PENDING,
                    member_names: ["流控阀门", A_CONCEPT_ALIAS],
                    rationale: "限流同族跨作者俗称，需要 Steward 审阅拉齐",
                  },
                ],
              }),
            ),
          };
        }
        if (body.includes(A_MARKER_A)) {
          return {
            status: 200,
            body: buildChatCompletion(
              discoveryJson({
                concepts: [
                  {
                    name: A_CONCEPT_PENDING,
                    summary: "事件摄入层的缓冲与回压组件。",
                    locator: "L8",
                    excerpt: "流式管道 在事件摄入层承担缓冲与回压。",
                  },
                  {
                    // E 段补充一个 A 作者候选，使归并组成员侧跨双作者（可被识别送审）
                    name: "流控阀门",
                    summary: "限流组件的工程同义说法。",
                    locator: "L8",
                    excerpt: "流式管道 在事件摄入层承担缓冲与回压。",
                  },
                ],
                relations: [
                  {
                    source_name: A_CONCEPT_PENDING,
                    target_name: A_CONCEPT_CERTIFIED,
                    relation_type: "DEPENDS_ON",
                    rationale: "限流窗口依赖事件时钟对齐口径。",
                    locator: "L10",
                    excerpt: "事件时钟对齐 决定流式管道的窗口统计口径。",
                  },
                ],
              }),
            ),
          };
        }
        if (body.includes(A_MARKER_B)) {
          return {
            status: 200,
            body: buildChatCompletion(
              discoveryJson({
                concepts: [
                  {
                    name: A_CONCEPT_ALIAS,
                    summary: "结算侧对同一缓冲组件的俗称。",
                    locator: "L8",
                    excerpt: "流量管道 是结算侧对同一缓冲组件的俗称。",
                  },
                ],
              }),
            ),
          };
        }
        return { status: 200, body: buildChatCompletion("{}") };
      });
      const run = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AI_DISCOVERY_RUN,
        DiscoveryRunResponseSchema,
        { scope: "incremental_authorized" },
        [200],
      );
      expect(run.status).toBe("completed");
      const loginUi = async (): Promise<void> => {
        await page.goto(`${stack.webBaseUrl}/`, { waitUntil: "networkidle" });
        const loginCard = page.getByTestId("auth-login-card");
        if (await loginCard.isVisible()) {
          await page.getByTestId("login-username-input").fill("owner");
          await page.getByTestId("login-password-input").fill(OWNER_PASSWORD);
          await page.getByTestId("btn-login-submit").click();
          await expect(loginCard).toBeHidden();
        }
      };
      const shoot = async (name: string, theme: string): Promise<string> => {
        const shotPath = path.join(SHOT_DIR, `${name}-${theme}.png`);
        await page.screenshot({ path: shotPath, fullPage: true });
        return shotPath;
      };

      const shots: string[] = [];
      for (const theme of ["light", "dark"] as const) {
        // 主题经 localStorage 单源（apps/web/src/lib/theme.ts cheeses.theme）；
        // 同一 page 多次 addInitScript 依序执行，后写入者生效。
        await page.addInitScript((mode) => {
          window.localStorage.setItem("cheeses.theme", mode);
        }, theme);
        await loginUi();

        // ② 消歧展示位：概念库 → 待我处理（同名候选展示作者消歧标签）
        await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
        await page.getByTestId("glossary-tree-pending").click();
        await expect(page.getByTestId("pending-triage-view")).toBeVisible();
        shots.push(await shoot("pending-disambiguation-labels", theme));

        // ④ incomplete_batches 警告态：从 UI 触发持续截断靶的发现 → 警告 Toast 可见
        //（ai-discovery.tsx：incomplete_batches 非零降级警告「另有 N 个批次未完成（补齐/截断作废）」）
        await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(truncDocItem.id)}`, {
          waitUntil: "networkidle",
        });
        await page.getByRole("tab", { name: "概念" }).click();
        await expect(page.getByTestId("action-ai-discover")).toBeVisible();
        await page.getByTestId("action-ai-discover").click();
        await expect(
          page.getByText(/批次未完成|补齐|截断作废|不完整|incomplete/i).first(),
        ).toBeVisible();
        shots.push(await shoot("incomplete-batches-warning", theme));

        // ① McpTokensCard：设置 → MCP（含创建弹层与一次性明文态；依赖 Server 多令牌路由，
        // 未落地时此段显式失败注明待汇合对象——前序消歧/警告实拍不受影响）
        const eTokenProbe = await ownerApi.request("GET", API_PATHS.MCP_TOKENS);
        assert.notEqual(
          eTokenProbe.status,
          404,
          "MCP 多令牌路由未就绪（GET /api/mcp/tokens 404）——待 Agent-Server 落地 routes/mcp-tokens.ts 后拍摄本段",
        );
        await createMcpTokenScoped(stack.apiBaseUrl, ownerApi, stack.vault, {
          name: `预签发对照令牌-${theme}`,
          scoped_domain_ids: [domainId],
        });
        await page.goto(`${stack.webBaseUrl}/#/settings`, { waitUntil: "networkidle" });
        await page.getByTestId("settings-menu-mcp").click();
        await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();
        shots.push(await shoot("mcp-tokens-card", theme));
        // 新建令牌（精确 testid，McpTokenCreateForm / McpTokenCreatedModal）：
        // 填名称 + 勾选开放域 → 签发 → 一次性明文弹窗可拍（关闭即不可再查）
        await expect(page.getByTestId("mcp-token-create-form")).toBeVisible();
        await page.getByTestId("mcp-token-name-input").fill(`实拍令牌-${theme}`);
        const scopeCheckbox = page.getByTestId(`mcp-token-domain-checkbox-${domainId}`);
        if (!(await scopeCheckbox.isChecked())) {
          await scopeCheckbox.click();
        }
        await page.getByTestId("btn-create-mcp-token").click();
        const createdModal = page.getByRole("dialog", { name: /令牌已创建/ });
        const modalShot = path.join(SHOT_DIR, `mcp-token-create-onetime-secret-${theme}.png`);
        await expect(createdModal).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId("mcp-token-created-plaintext")).toBeVisible();
        await createdModal.screenshot({ path: modalShot, animations: "disabled" });
        shots.push(modalShot);
        await page.getByTestId("btn-close-created-token").click();
        await expect(createdModal).toBeHidden();
      }

      // ③ CrossUserClusterCard：治理收件箱（跨作者归并提案卡；依赖管线接线 + Web M18 卡片，
      // 置于双主题循环之后——未接线时此段显式失败，前序 8 张实拍不受影响）
      const eProposalProbe = await ownerApi.request(
        "GET",
        `${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue`,
      );
      const eQueueItems = (
        eProposalProbe.json as {
          items?: Array<{ target_kind: string; action_id: string }>;
        }
      ).items;
      const eClusterProposal = eQueueItems?.some(
        (p) => p.target_kind === "cluster" && p.action_id === "cluster.accept",
      );
      assert.ok(eClusterProposal, "跨作者归并提案必须出现在 Steward 队列中");
      for (const theme of ["light", "dark"] as const) {
        await page.addInitScript((mode) => {
          window.localStorage.setItem("cheeses.theme", mode);
        }, theme);
        await loginUi();
        await page.goto(`${stack.webBaseUrl}/#/governance`, { waitUntil: "networkidle" });
        // 卡片挂「待我审批」Tab 内（antd Tabs 懒渲染，m17 同款先例）
        await page.getByRole("tab", { name: /待我审批/ }).click();
        await expect(page.getByTestId("cross-user-cluster-card")).toBeVisible();
        shots.push(await shoot("cross-user-cluster-card", theme));
      }
      // 产物清单必须齐全（浅/深各一套 × 4 面 + 跨人卡两拍）
      expect(shots.length).toBe(10);
      for (const shot of shots) {
        expect(fs.existsSync(shot)).toBe(true);
      }
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });
});
