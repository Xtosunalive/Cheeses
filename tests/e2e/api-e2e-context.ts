import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type ApiErrorEnvelope, ApiErrorEnvelopeSchema } from "../../packages/shared/src/index.js";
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
  "audit-chain-head.json",
  "write-intent.json",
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
}

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly vault: Pick<IsolatedVault, "dir" | "realDir">,
  ) {}

  async request(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    body?: unknown,
  ): Promise<HttpJsonResult> {
    const headers: Record<string, string> = {};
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

    return { status: res.status, rawText, json: parsed };
  }

  async expectSuccess<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    schema: SafeParseSchema<T>,
    body?: unknown,
    allowedStatuses: readonly number[] = [200, 201],
  ): Promise<T> {
    const res = await this.request(method, routePath, body);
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
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    expectedStatus: number,
    body?: unknown,
    expectedCode?: string,
  ): Promise<ApiErrorEnvelope> {
    const res = await this.request(method, routePath, body);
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
