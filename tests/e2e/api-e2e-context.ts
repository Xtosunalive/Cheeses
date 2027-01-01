import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  type ApiErrorEnvelope,
  ApiErrorEnvelopeSchema,
  type AuthMode,
} from "../../packages/shared/src/index.js";
import { type IsolatedVault, assertNoPathLeakage, snapshotFiles } from "./fixtures.js";

/**
 * `.cheeses/` 白名单：派生索引本体、SQLite WAL 伴生文件（contract 06 §五）、
 * M5 监听偏好 `local-mounts.yaml`（contract 06 §2.5）
 * 与 M8 本机私有安全配置 `local-security.json`（0600，contract 06 §2.4 / ADR-050）。
 */
const ALLOWED_INDEX_FILES = new Set([
  "index.sqlite",
  "index.sqlite-wal",
  "index.sqlite-shm",
  "collab.sqlite",
  "collab.sqlite-wal",
  "collab.sqlite-shm",
  "vectors.sqlite",
  "vectors.sqlite-wal",
  "vectors.sqlite-shm",
  "audit-chain-head.json",
  "write-intent.json",
  "server.lock",
  "local-mounts.yaml",
  "local-security.json",
]);

export interface FileSnapshot {
  readonly sha256: string;
  readonly bytes: Buffer;
}

export function snapshotVaultFiles(
  vaultDir: string,
  relPaths: readonly string[],
): Map<string, FileSnapshot> {
  return snapshotFiles(vaultDir, relPaths);
}

/** 红队断言：库内 `.cheeses/` 只允许派生索引（index.sqlite 及 -wal/-shm）。 */
export function assertCheesesIndexOnly(vault: Pick<IsolatedVault, "dir">, context: string): void {
  const cheesesDir = path.join(vault.dir, ".cheeses");
  assert.ok(
    fs.existsSync(cheesesDir),
    `${context}: 服务启动后必须在库内生成 .cheeses/ 派生索引目录`,
  );
  const entries = fs.readdirSync(cheesesDir);
  const unexpected = entries.filter((name) => !ALLOWED_INDEX_FILES.has(name));
  assert.deepEqual(
    unexpected,
    [],
    `${context}: .cheeses/ 内仅允许 index.sqlite（及 -wal/-shm）派生索引文件，出现意外产物: ${unexpected.join(", ")}`,
  );
  for (const name of entries) {
    assert.ok(
      !name.endsWith(".md"),
      `${context}: .cheeses/ 内严禁出现任何 .md 原文副本（发现 ${name}）`,
    );
  }
}

/** 红队断言：全库范围内严禁出现与原始笔记逐字节相同的副本（原文本体除外）。 */
export function assertNoByteIdenticalNoteCopies(
  vault: Pick<IsolatedVault, "dir">,
  noteRelPaths: readonly string[],
  context: string,
): void {
  const allFiles = collectAllFilesRelative(vault.dir);
  for (const noteRel of noteRelPaths) {
    const noteBytes = fs.readFileSync(path.join(vault.dir, noteRel));
    const copies = allFiles.filter((rel) => {
      return Buffer.compare(fs.readFileSync(path.join(vault.dir, rel)), noteBytes) === 0;
    });
    assert.deepEqual(
      copies,
      [noteRel],
      `${context}: 库内绝不能出现原始笔记 ${noteRel} 的副本（发现: ${copies.join(", ") || "无"}）`,
    );
  }
}

export function collectAllFilesRelative(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, fullPath).split(path.sep).join("/"));
      }
    }
  };
  walk(rootDir);
  return results;
}

interface SafeParseSchema<T> {
  safeParse(
    input: unknown,
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly message: string } };
}

interface HttpJsonResult {
  readonly status: number;
  readonly rawText: string;
  readonly json: unknown;
  readonly headers?: Headers;
}

export interface RequestOptions {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly captureSetCookie?: boolean;
}

export class ApiClient {
  private cookieHeader: string | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly vault: Pick<IsolatedVault, "dir" | "realDir">,
  ) {}

  setCookie(cookie: string | undefined): void {
    this.cookieHeader = cookie;
  }

  getCookie(): string | undefined {
    return this.cookieHeader;
  }

  async request(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    routePath: string,
    body?: unknown,
    options?: Omit<RequestOptions, "body">,
  ): Promise<HttpJsonResult> {
    const headers: Record<string, string> = {};
    if (this.cookieHeader) {
      headers.cookie = this.cookieHeader;
    }
    if (options?.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        headers[k] = v;
      }
    }
    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      serializedBody = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers,
      body: serializedBody,
      signal: AbortSignal.timeout(15_000),
    });

    if (options?.captureSetCookie) {
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) {
        const firstPair = setCookie.split(";")[0]?.trim();
        if (firstPair) {
          this.cookieHeader = firstPair;
        }
      }
    }

    const rawText = await res.text();
    assertNoPathLeakage(rawText, this.vault, `${method} ${routePath} (HTTP ${res.status})`);

    let parsed: unknown;
    try {
      parsed = rawText.length > 0 ? JSON.parse(rawText) : null;
    } catch (err) {
      throw new Error(
        `${method} ${routePath} (HTTP ${res.status}) 返回了非 JSON 响应: ${rawText.slice(0, 300)}`,
        { cause: err },
      );
    }

    return { status: res.status, rawText, json: parsed, headers: res.headers };
  }

  async requestRaw(
    method: "GET" | "POST",
    routePath: string,
    options?: {
      readonly body?: BodyInit;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ): Promise<{ readonly status: number; readonly bytes: Buffer; readonly headers: Headers }> {
    const headers: Record<string, string> = {};
    if (this.cookieHeader) {
      headers.cookie = this.cookieHeader;
    }
    if (options?.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        headers[k] = v;
      }
    }
    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers,
      body: options?.body,
      signal: AbortSignal.timeout(30_000),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes, headers: res.headers };
  }

  async expectSuccess<T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    routePath: string,
    schema: SafeParseSchema<T>,
    body?: unknown,
    allowedStatuses: readonly number[] = [200, 201],
    options?: Omit<RequestOptions, "body">,
  ): Promise<T> {
    const res = await this.request(method, routePath, body, options);
    assert.ok(
      allowedStatuses.includes(res.status),
      `预期 ${method} ${routePath} 返回 ${allowedStatuses.join("/")}，实际 HTTP ${res.status}: ${res.rawText}`,
    );
    const parsed = schema.safeParse(res.json);
    assert.ok(
      parsed.success,
      `${method} ${routePath} 响应体不符合 Zod 契约: ${parsed.success ? "" : parsed.error.message}\n原始响应: ${res.rawText}`,
    );
    return parsed.data;
  }

  async expectError(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    routePath: string,
    expectedStatus: number,
    body?: unknown,
    expectedCode?: string,
    options?: Omit<RequestOptions, "body">,
  ): Promise<ApiErrorEnvelope> {
    const res = await this.request(method, routePath, body, options);
    assert.equal(
      res.status,
      expectedStatus,
      `预期 ${method} ${routePath} 返回 HTTP ${expectedStatus}，实际 HTTP ${res.status}: ${res.rawText}`,
    );
    const parsed = ApiErrorEnvelopeSchema.safeParse(res.json);
    assert.ok(
      parsed.success,
      `${method} ${routePath} (HTTP ${res.status}) 错误信封不符合 ApiErrorEnvelopeSchema: ${parsed.success ? "" : parsed.error.message}\n原始响应: ${res.rawText}`,
    );
    if (expectedCode) {
      assert.equal(
        parsed.data.error.code,
        expectedCode,
        `预期错误码 ${expectedCode}，实际 ${parsed.data.error.code}: ${res.rawText}`,
      );
    }
    return parsed.data;
  }
}

export interface CaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
  readonly durationMs: number;
}

/** 剧本 1–5 + 红队套件共享的可变状态（跨段流转的 UUID / 关系 ID / 哈希）。 */
export interface GoldenScenarioState {
  dlqConceptId: string;
  conceptCId: string;
  conceptDId: string;
  conceptDNotePath: string;
  draftConceptId: string;
  kafkaDocId: string;
  relationKafkaToDlqId: string;
  relationKafkaToDId: string;
  kafkaCurrentFileSha: string;
}

export function createGoldenScenarioState(): GoldenScenarioState {
  return {
    dlqConceptId: "",
    conceptCId: "",
    conceptDId: "",
    conceptDNotePath: "",
    draftConceptId: "",
    kafkaDocId: "",
    relationKafkaToDlqId: "",
    relationKafkaToDId: "",
    kafkaCurrentFileSha: "",
  };
}

export interface GoldenContext {
  readonly api: ApiClient;
  /** 隔离服务基址（供 fixtures 里带 assertNoPathLeakage 的 M5 辅助直接使用）。 */
  readonly baseUrl: string;
  readonly vault: IsolatedVault;
  readonly state: GoldenScenarioState;
  readonly preScanSnapshots: Map<string, FileSnapshot>;
}

export type CaseRunner = (name: string, fn: () => Promise<void>) => Promise<void>;

// ---------------------------------------------------------------------------
// v2.0 M15: collab.sqlite & CHEESES_AUTH_MODE isolated helpers
// ---------------------------------------------------------------------------

export interface AuthModeEnvOptions {
  readonly authMode: AuthMode;
  readonly bootstrapToken?: string;
  readonly sessionSecret?: string;
  readonly oidc?: {
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly redirectUri: string;
  };
  readonly extraEnv?: Readonly<Record<string, string>>;
}

/**
 * 构建隔离的 v2.0 认证环境变量（全部基于临时目录与隔离端口，绝不碰用户真实目录）。
 */
export function buildAuthModeExtraEnv(options: AuthModeEnvOptions): Record<string, string> {
  const env: Record<string, string> = {
    CHEESES_AUTH_MODE: options.authMode,
    CHEESES_SESSION_SECRET: options.sessionSecret ?? "isolated-e2e-session-secret-only",
    ...options.extraEnv,
  };
  if (options.bootstrapToken !== undefined) {
    env.CHEESES_BOOTSTRAP_TOKEN = options.bootstrapToken;
  }
  if (options.oidc) {
    env.CHEESES_OIDC_ISSUER = options.oidc.issuer;
    env.CHEESES_OIDC_CLIENT_ID = options.oidc.clientId;
    env.CHEESES_OIDC_CLIENT_SECRET = options.oidc.clientSecret ?? "";
    env.CHEESES_OIDC_REDIRECT_URI = options.oidc.redirectUri;
  }
  return env;
}

export interface CollabSqliteHandle {
  prepare(sql: string): {
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
    all: (...params: unknown[]) => Record<string, unknown>[];
    run: (...params: unknown[]) => { changes: number };
  };
  close(): void;
}

export function openCollabSqlite(vaultDir: string, readonly = true): CollabSqliteHandle {
  const collabPath = path.join(vaultDir, ".cheeses", "collab.sqlite");
  assert.ok(fs.existsSync(collabPath), `collab.sqlite 不存在: ${collabPath}`);
  const requireFromServer = createRequire(
    path.join(import.meta.dirname, "../../apps/server/src/app.js"),
  );
  const SqliteDb = requireFromServer("better-sqlite3") as new (
    filePath: string,
    options?: { readonly readonly?: boolean; readonly fileMustExist?: boolean },
  ) => CollabSqliteHandle;
  return new SqliteDb(collabPath, { readonly, fileMustExist: true });
}

export const COLLAB_REQUIRED_TABLES = [
  "org_departments",
  "org_users",
  "accounts",
  "auth_sessions",
  "change_proposals",
  "activity_events",
  "hash_audit_entries",
  "mcp_tokens",
  "system_change_cursors",
  "concept_revisions",
] as const;

export function assertCollabTablesPresent(vaultDir: string): void {
  const db = openCollabSqlite(vaultDir, true);
  try {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
      name: string;
    }>;
    const tableSet = new Set(rows.map((r) => r.name));
    for (const expected of COLLAB_REQUIRED_TABLES) {
      assert.ok(tableSet.has(expected), `collab.sqlite 缺少必需表: ${expected}`);
    }
  } finally {
    db.close();
  }
}

export interface SeedChangeProposalInput {
  readonly proposalId: string;
  readonly targetKind?: "concept" | "relation" | "cluster";
  readonly targetId: string;
  readonly actionId: string;
  readonly riskTier?: "L1" | "L2" | "L3";
  readonly submitterUserId: string;
  readonly status?: "pending" | "approved" | "rejected" | "superseded" | "withdrawn";
  readonly patchPayloadJson?: string;
}

/**
 * M15 测试夹具：直接向隔离库 `.cheeses/collab.sqlite` 写入一条 `change_proposals` 记录，
 * 用于剧本 18 验证整包备份导出与无损恢复对该协作事务表的完整保留。
 */
export function seedChangeProposalInCollab(vaultDir: string, input: SeedChangeProposalInput): void {
  const db = openCollabSqlite(vaultDir, false);
  try {
    db.prepare(
      `INSERT INTO change_proposals (
         proposal_id, target_kind, target_id, action_id, risk_tier,
         submitter_user_id, assignee_steward_ids_json, base_file_sha256,
         base_snapshot_json, patch_payload_json, conflict_fields_json,
         status, review_comment, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, '[]', '', '{}', ?, '[]', ?, '', ?)`,
    ).run(
      input.proposalId,
      input.targetKind ?? "concept",
      input.targetId,
      input.actionId,
      input.riskTier ?? "L3",
      input.submitterUserId,
      input.patchPayloadJson ?? '{"summary":"fixture proposal"}',
      input.status ?? "pending",
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}
