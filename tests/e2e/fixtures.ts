import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  ConceptDetailResponseSchema,
  ConceptWakeupResponseSchema,
  type ConceptWriteResponse,
  ConceptWriteResponseSchema,
  DEFAULT_DOMAIN_ID,
  type DocumentsTreeResponse,
  DocumentsTreeResponseSchema,
  type GetSettingsResponse,
  GetSettingsResponseSchema,
  type IgnorePathsResponse,
  IgnorePathsResponseSchema,
  SPEC_VERSION,
  type ScanLibraryResponse,
  ScanLibraryResponseSchema,
  type SystemStatusResponse,
  SystemStatusResponseSchema,
  type UpdateWatcherResponse,
  UpdateWatcherResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
export const SERVER_ENTRY = path.resolve(REPO_ROOT, "apps/server/src/index.ts");
export const WEB_DIR = path.resolve(REPO_ROOT, "apps/web");

export const INITIAL_KAFKA_CONCEPT_ID = "c0000001-0000-4000-8000-000000000001";
export const INITIAL_KAFKA_NOTE_PATH = "concepts/Apache-Kafka.md";

/**
 * Rich free-body section inside concepts/Apache-Kafka.md containing:
 * - plain prose
 * - a Markdown table
 * - a fenced code block with a fake `## 要点` heading
 * Used by Scenario 5 to verify block-patcher preserves every single byte.
 */
export const INITIAL_KAFKA_FREE_BODY = [
  "## 说明与思考",
  "Apache Kafka 通过顺序磁盘写与零拷贝机制维持稳定吞吐，定位故障时优先核查消费延迟与副本同步状态。",
  "",
  "| 排查维度 | 典型症状 | 优先检查项 |",
  "| :--- | :--- | :--- |",
  "| 生产端 | 发送超时或丢消息 | `acks` 与重试次数配置 |",
  "| 消费端 | 吞吐骤降或重复消费 | 分区再平衡与提交偏移量 |",
  "",
  "```markdown",
  "## 要点",
  "- 这是围栏代码块里的假要点标题，block-patcher 必须原样保留它",
  "```",
  "",
  "自由正文末尾标记：KEEP_FREE_BODY_EXACT_BYTES_2026",
].join("\n");

export const INITIAL_KAFKA_CONCEPT_CONTENT = [
  "---",
  `spec_version: "${SPEC_VERSION}"`,
  `id: "${INITIAL_KAFKA_CONCEPT_ID}"`,
  "domain_ids:",
  `  - "${DEFAULT_DOMAIN_ID}"`,
  'name: "Apache Kafka"',
  "aliases:",
  '  - "Kafka"',
  'summary: "基于顺序日志与分区消费组的高吞吐分布式消息系统，适合事件流与削峰填谷。"',
  "tags:",
  '  - "消息队列"',
  'certification: "certified"',
  "ontology_version: 1",
  "properties:",
  '  通信协议: "TCP"',
  '  保留期: "7 天"',
  "evidence: []",
  "---",
  "",
  "# Apache Kafka",
  "",
  "## 要点",
  "- 高吞吐依赖磁盘顺序写与零拷贝传输，而非全靠内存缓冲",
  "- 消费者组并发上限受分区数约束，扩缩容会触发分区再平衡",
  "",
  INITIAL_KAFKA_FREE_BODY,
  "",
].join("\n");

export const SAMPLE_NOTES: Readonly<Record<string, string>> = {
  "notes/kafka.md": [
    "# Kafka 实践笔记",
    "",
    "生产环境采用 [[Apache Kafka]] 搭配 [[死信队列]] 隔离消费失败的消息，同时通过 [[Kafka]] 别名验证已收录概念不会重复进入待确认。",
    "",
    "排查吞吐瓶颈时，需区分 Broker 顺序写压力与下游消费者处理耗时。",
    "",
    "```ts",
    "// 围栏代码块里的假双链，remark AST 解析必须跳过",
    'const ignored = "[[假代码块双链]]";',
    "```",
    "",
  ].join("\n"),
  "notes/redis.md": [
    "# Redis 缓存实践",
    "",
    "高并发读写场景常用 [[Redis 缓存]] 配合 [[Apache Kafka]] 做异步削峰，并重点防范 [[缓存穿透]] 问题。",
    "",
    "本文顺带记录一个待忽略的候选词 [[测试噪音词]]，用于验证永久驳回与改文哈希变化后的重新提示。",
    "",
  ].join("\n"),
  "notes/draft.md": [
    "# 临时架构草稿",
    "",
    "这是一份短期草稿笔记，仅在此处提到 [[临时草稿概念]]，用于验证删除原始文档后概念保留且出处标为已移除。",
    "",
  ].join("\n"),
};

export interface IsolatedVault {
  readonly dir: string;
  readonly realDir: string;
  readonly name: string;
  cleanup: () => void;
}

export interface CreateVaultOptions {
  readonly seedNotes?: boolean;
  readonly seedInitialConcept?: boolean;
  readonly seedExcludedNoise?: boolean;
}

const activeTempDirs = new Set<string>();
const activeCleanups = new Set<() => Promise<void> | void>();

let signalHandlersInstalled = false;

function installProcessCleanupHandlers(): void {
  if (signalHandlersInstalled) {
    return;
  }
  signalHandlersInstalled = true;

  const emergencyCleanup = (): void => {
    for (const fn of [...activeCleanups]) {
      try {
        void fn();
      } catch {
        // best-effort on signal exit
      }
    }
    for (const dir of [...activeTempDirs]) {
      try {
        fs.rmSync(dir, {
          recursive: true,
          force: true,
          maxRetries: process.platform === "win32" ? 15 : 0,
          retryDelay: 50,
        });
      } catch {
        // best-effort on signal exit
      }
    }
  };

  process.once("SIGINT", () => {
    emergencyCleanup();
    process.exit(130);
  });
  process.once("SIGTERM", () => {
    emergencyCleanup();
    process.exit(143);
  });
}

export function writeTextFile(baseDir: string, relPath: string, content: string): string {
  const fullPath = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

export function sha256File(absPath: string): string {
  const bytes = fs.readFileSync(absPath);
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

export function snapshotFiles(
  vaultDir: string,
  relPaths: readonly string[],
): Map<string, { sha256: string; bytes: Buffer }> {
  const map = new Map<string, { sha256: string; bytes: Buffer }>();
  for (const relPath of relPaths) {
    const absPath = path.join(vaultDir, relPath);
    const bytes = fs.readFileSync(absPath);
    const sha256 = `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
    map.set(relPath, { sha256, bytes });
  }
  return map;
}

/**
 * M5（AC-R1-04）sources.yaml 语义冻结量尺：每次同步（boot/watcher/校准/黑名单变更）
 * 都会整批重写 `ontology/sources.yaml` 并刷新每条目的 `last_scanned_at` 扫描戳
 * （契约 06 §三：扫描元数据，非内容基线）。真身不变量因此为「除扫描戳外逐字节冻结」
 * —— 条目集合 / relative_path / acknowledged_hash / ingested_at 任何变化都会在此比较中暴露。
 */
export function stripScanStamps(text: string): string {
  return text.replace(/^(\s*)last_scanned_at:.*$/gm, "$1last_scanned_at: <scan-stamp>");
}

export function stripScanStampsBytes(bytes: Buffer): string {
  return stripScanStamps(bytes.toString("utf8"));
}

export function seedSampleNotes(vaultDir: string): void {
  for (const [relPath, content] of Object.entries(SAMPLE_NOTES)) {
    writeTextFile(vaultDir, relPath, content);
  }
}

export function seedInitialConcept(vaultDir: string): void {
  writeTextFile(vaultDir, INITIAL_KAFKA_NOTE_PATH, INITIAL_KAFKA_CONCEPT_CONTENT);
}

export function seedExcludedNoiseFiles(vaultDir: string): void {
  writeTextFile(vaultDir, ".obsidian/workspace.md", "# Obsidian\n[[隐藏目录假概念]]\n");
  writeTextFile(vaultDir, ".git/commit-notes.md", "# Git\n[[Git目录假概念]]\n");
  writeTextFile(vaultDir, "ontology/readme.md", "# Ontology\n[[本体目录假概念]]\n");
  writeTextFile(vaultDir, "notes/raw-log.txt", "非 markdown 文件 [[非MD假概念]]\n");
}

/**
 * M4 seeds: a history note that plain-mentions a term (never wikilinked), used by the
 * reverse-wakeup browser scenario; and an RFC-7519-flavored note body for ⌘K property search.
 */
export function seedPlainMentionNote(vaultDir: string, term: string): string {
  const relPath = "notes/wakeup-history.md";
  writeTextFile(
    vaultDir,
    relPath,
    ["# 历史唤醒草稿", "", `早期架构草稿里已经讨论过 ${term} 的雏形与降级策略。`, ""].join("\n"),
  );
  return relPath;
}

/**
 * M4 API seeding helpers (browser scenarios create certified concepts through the same
 * Command endpoints the UI uses, so no business source code is ever written by QA).
 */
async function postJsonExpectOk<T>(
  apiBaseUrl: string,
  routePath: string,
  body: unknown,
  parse: (raw: unknown) => T,
): Promise<T> {
  const res = await fetch(`${apiBaseUrl}${routePath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`seed ${routePath} 失败: HTTP ${res.status}: ${await res.text()}`);
  }
  return parse(await res.json());
}

export async function scanLibraryViaApi(apiBaseUrl: string): Promise<ScanLibraryResponse> {
  return postJsonExpectOk(apiBaseUrl, API_PATHS.LIBRARY_SCAN, {}, (raw) =>
    ScanLibraryResponseSchema.parse(raw),
  );
}

export async function createConceptViaApi(
  apiBaseUrl: string,
  body: {
    name: string;
    aliases?: string[];
    summary: string;
    key_points: string[];
    tags?: string[];
    properties?: Record<string, string | number | boolean>;
    /** M9：指定归属逻辑知识域（缺省落默认知识域）。 */
    domain_ids?: string[];
    evidence?: Array<{
      document_id: string;
      relative_path: string;
      content_hash: string;
      locator: string;
      excerpt: string;
    }>;
  },
): Promise<ConceptWriteResponse> {
  return postJsonExpectOk(apiBaseUrl, API_PATHS.CONCEPTS, body, (raw) =>
    ConceptWriteResponseSchema.parse(raw),
  );
}

/**
 * M5 API 辅助（ADR-039）：旧 `GET /api/documents` 平铺列表与 `POST /api/documents/register`
 * 已废除，统一走 `GET /api/documents/tree` 与 settings/watcher 接缝。
 * 全部辅助自带 assertNoPathLeakage 红线钩子 + Zod 契约 parse。
 */
type LeakageCheckTarget = Pick<IsolatedVault, "dir" | "realDir">;

async function requestJsonViaApi<T>(
  apiBaseUrl: string,
  routePath: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  vault: LeakageCheckTarget,
  parse: (raw: unknown) => T,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {};
  let serializedBody: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    serializedBody = JSON.stringify(body);
  }
  const res = await fetch(`${apiBaseUrl}${routePath}`, {
    method,
    headers,
    body: serializedBody,
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assertNoPathLeakage(rawText, vault, `${method} ${routePath} (HTTP ${res.status})`);
  if (!res.ok) {
    throw new Error(`${method} ${routePath} 失败: HTTP ${res.status}: ${rawText.slice(0, 300)}`);
  }
  let parsed: unknown;
  try {
    parsed = rawText.length > 0 ? JSON.parse(rawText) : null;
  } catch (err) {
    throw new Error(`${method} ${routePath} 返回了非 JSON 响应: ${rawText.slice(0, 300)}`, {
      cause: err,
    });
  }
  return parse(parsed);
}

export interface DocumentsTreeQueryInput {
  readonly source_root?: string;
  readonly dir_path?: string;
  readonly drifted_only?: boolean;
  readonly include_blacklisted?: boolean;
  readonly q?: string;
}

/** GET /api/documents/tree（三层钻取树 + 同构汇总表，默认排除黑名单文档）。 */
export async function getDocumentsTreeViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
  query: DocumentsTreeQueryInput = {},
): Promise<DocumentsTreeResponse> {
  const params = new URLSearchParams();
  if (query.source_root !== undefined) params.set("source_root", query.source_root);
  if (query.dir_path !== undefined) params.set("dir_path", query.dir_path);
  if (query.drifted_only !== undefined) params.set("drifted_only", String(query.drifted_only));
  if (query.include_blacklisted !== undefined) {
    params.set("include_blacklisted", String(query.include_blacklisted));
  }
  if (query.q !== undefined) params.set("q", query.q);
  const qs = params.toString();
  return requestJsonViaApi(
    apiBaseUrl,
    `${API_PATHS.DOCUMENTS_TREE}${qs ? `?${qs}` : ""}`,
    "GET",
    vault,
    (raw) => DocumentsTreeResponseSchema.parse(raw),
  );
}

/** GET /api/system/status（M5 精确 8 字段 + recent_sync_events 同步流水）。 */
export async function getSystemStatusViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
): Promise<SystemStatusResponse> {
  return requestJsonViaApi(apiBaseUrl, API_PATHS.SYSTEM_STATUS, "GET", vault, (raw) =>
    SystemStatusResponseSchema.parse(raw),
  );
}

/** GET /api/settings（治理配置总览：ontology_version / ignore_paths / watcher_enabled）。 */
export async function getSettingsViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
): Promise<GetSettingsResponse> {
  return requestJsonViaApi(apiBaseUrl, API_PATHS.SETTINGS, "GET", vault, (raw) =>
    GetSettingsResponseSchema.parse(raw),
  );
}

/** POST /api/settings/ignore-paths（加入目录黑名单，VAL-06 校验失败会抛非 2xx）。 */
export async function addIgnorePathViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
  body: { source_root?: string; path_prefix: string },
): Promise<IgnorePathsResponse> {
  return requestJsonViaApi(
    apiBaseUrl,
    API_PATHS.SETTINGS_IGNORE_PATHS,
    "POST",
    vault,
    (raw) => IgnorePathsResponseSchema.parse(raw),
    body,
  );
}

/** DELETE /api/settings/ignore-paths（移出黑名单自动重扫，返回 restored_docs_count）。 */
export async function removeIgnorePathViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
  body: { source_root?: string; path_prefix: string },
): Promise<IgnorePathsResponse> {
  return requestJsonViaApi(
    apiBaseUrl,
    API_PATHS.SETTINGS_IGNORE_PATHS,
    "DELETE",
    vault,
    (raw) => IgnorePathsResponseSchema.parse(raw),
    body,
  );
}

/** PATCH /api/settings/watcher（启停实时监听并持久化 .cheeses/local-mounts.yaml）。 */
export async function patchWatcherViaApi(
  apiBaseUrl: string,
  vault: LeakageCheckTarget,
  enabled: boolean,
): Promise<UpdateWatcherResponse> {
  return requestJsonViaApi(
    apiBaseUrl,
    API_PATHS.SETTINGS_WATCHER,
    "PATCH",
    vault,
    (raw) => UpdateWatcherResponseSchema.parse(raw),
    { enabled },
  );
}

export async function fetchConceptWakeupViaApi(apiBaseUrl: string, conceptId: string) {
  const res = await fetch(`${apiBaseUrl}${apiPathHelpers.conceptWakeupById(conceptId)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`GET wakeup 失败: HTTP ${res.status}`);
  }
  return ConceptWakeupResponseSchema.parse(await res.json());
}

export async function fetchConceptDetailViaApi(
  apiBaseUrl: string,
  conceptId: string,
): Promise<ConceptDetailResponse> {
  const res = await fetch(`${apiBaseUrl}${apiPathHelpers.conceptById(conceptId)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`GET 概念详情失败: HTTP ${res.status}`);
  }
  return ConceptDetailResponseSchema.parse(await res.json());
}

/**
 * Creates an isolated temporary vault strictly under os.tmpdir().
 * Never touches any real user note directory.
 */
export function createIsolatedVault(options: CreateVaultOptions = {}): IsolatedVault {
  installProcessCleanupHandlers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-"));
  const realDir = fs.realpathSync(dir);
  activeTempDirs.add(dir);

  if (options.seedNotes) {
    seedSampleNotes(dir);
  }
  if (options.seedInitialConcept) {
    seedInitialConcept(dir);
  }
  if (options.seedExcludedNoise) {
    seedExcludedNoiseFiles(dir);
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    activeTempDirs.delete(dir);
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 15 : 0,
      retryDelay: 50,
    });
  };

  return {
    dir,
    realDir,
    name: path.basename(realDir),
    cleanup,
  };
}

/**
 * Dynamically allocates an ephemeral free TCP port on 127.0.0.1.
 */
export function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("无法分配本地空闲端口")));
        return;
      }
      const { port } = addr;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function killProcessTree(child: ChildProcess, timeoutMs = 4000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });

  const killGroupOrPid = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) {
      return;
    }
    if (process.platform === "win32") {
      try {
        // Windows 下 tsx 会拉起子 node 进程，仅 kill(child.pid) 可能残留孙进程占用 SQLite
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

  killGroupOrPid("SIGTERM");

  const timedOut = await Promise.race([
    exitPromise.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
  ]);

  if (timedOut && child.exitCode === null && child.signalCode === null) {
    killGroupOrPid("SIGKILL");
    await Promise.race([exitPromise, new Promise<void>((resolve) => setTimeout(resolve, 1500))]);
  }
}

function resolveTsxCli(): string {
  return createRequire(import.meta.url).resolve("tsx/cli");
}

function resolveViteCli(): string {
  const vitePkg = createRequire(path.join(WEB_DIR, "package.json")).resolve("vite/package.json");
  return path.join(path.dirname(vitePkg), "bin/vite.js");
}

async function waitForHttpReady(
  url: string,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "未收到响应";

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `子进程在就绪前提前退出 (code=${String(child.exitCode)}, signal=${String(child.signalCode)})。\n输出日志:\n${getLogs()}`,
      );
    }

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        return;
      }
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 150));
  }

  throw new Error(
    `等待 ${url} 就绪超时 (${timeoutMs}ms)，最后错误: ${lastErr}\n输出日志:\n${getLogs()}`,
  );
}

export interface IsolatedServerHandle {
  readonly port: number;
  readonly baseUrl: string;
  readonly vaultDir: string;
  readonly child: ChildProcess;
  getLogs: () => string;
  stop: () => Promise<void>;
}

/**
 * Spawns apps/server/src/index.ts in complete isolation against a temp vault and ephemeral port.
 * `extraEnv`（M8 起供 PII/AI 对抗夹具注入 mock 端点 env：CHEESES_AI_* / 密钥变量）叠加在
 * 基础隔离 env 之上，绝不落盘、绝不触碰真实用户环境。
 */
export async function startIsolatedServer(options: {
  readonly vaultDir: string;
  readonly port?: number;
  readonly readyTimeoutMs?: number;
  readonly extraEnv?: Readonly<Record<string, string>>;
}): Promise<IsolatedServerHandle> {
  installProcessCleanupHandlers();
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`后端入口文件不存在: ${SERVER_ENTRY}`);
  }

  const port = options.port ?? (await allocateFreePort());
  const tsxCli = resolveTsxCli();

  let isolatedRegistryDir: string | undefined;
  let registryPath = options.extraEnv?.CHEESES_LIBRARY_REGISTRY_PATH?.trim();
  if (!registryPath) {
    isolatedRegistryDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-reg-"));
    registryPath = path.join(isolatedRegistryDir, "libraries.json");
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHEESES_LIBRARY_DIR: options.vaultDir,
    CHEESES_LIBRARY_REGISTRY_PATH: registryPath,
    CHEESES_AUTH_MODE: "disabled_local_only",
    HOST: "127.0.0.1",
    PORT: String(port),
    ...options.extraEnv,
  };

  // --conditions=development：子进程直消费 @cheeses/shared 源码（v3.2 #65-E，杜绝陈旧 dist）
  const child = spawn(process.execPath, [tsxCli, "--conditions=development", SERVER_ENTRY], {
    cwd: REPO_ROOT,
    env,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logChunks: string[] = [];
  const appendLog = (prefix: string, data: Buffer): void => {
    logChunks.push(`[${prefix}] ${data.toString("utf8")}`);
    if (logChunks.length > 200) {
      logChunks.shift();
    }
  };
  child.stdout?.on("data", (buf: Buffer) => appendLog("server:out", buf));
  child.stderr?.on("data", (buf: Buffer) => appendLog("server:err", buf));

  const getLogs = (): string => logChunks.join("");

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    activeCleanups.delete(stop);
    await killProcessTree(child);
    if (isolatedRegistryDir) {
      fs.rmSync(isolatedRegistryDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  };
  activeCleanups.add(stop);

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHttpReady(
      `${baseUrl}${API_PATHS.AUTH_STATUS}`,
      child,
      getLogs,
      options.readyTimeoutMs ?? 20_000,
    );
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    port,
    baseUrl,
    vaultDir: options.vaultDir,
    child,
    getLogs,
    stop,
  };
}

/**
 * Spawns apps/server/src/index.ts with arbitrary env overrides and waits for process exit.
 * Used to verify fail-closed boot when CHEESES_LIBRARY_DIR is missing or invalid (AC-R7-02).
 */
export async function runServerExpectExit(
  envOverrides: Record<string, string | undefined>,
  timeoutMs = 10_000,
): Promise<{
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}> {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`后端入口文件不存在: ${SERVER_ENTRY}`);
  }

  const tsxCli = resolveTsxCli();
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  let isolatedRegistryDir: string | undefined;
  if (
    !Object.prototype.hasOwnProperty.call(envOverrides, "CHEESES_LIBRARY_REGISTRY_PATH") &&
    !env.CHEESES_LIBRARY_REGISTRY_PATH
  ) {
    isolatedRegistryDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-reg-"));
    env.CHEESES_LIBRARY_REGISTRY_PATH = path.join(isolatedRegistryDir, "libraries.json");
  }

  // --conditions=development：与 startIsolatedServer 同口径（v3.2 #65-E）
  const child = spawn(process.execPath, [tsxCli, "--conditions=development", SERVER_ENTRY], {
    cwd: REPO_ROOT,
    env,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (buf: Buffer) => {
    stdout += buf.toString("utf8");
  });
  child.stderr?.on("data", (buf: Buffer) => {
    stderr += buf.toString("utf8");
  });

  try {
    const exited = await Promise.race([
      new Promise<{ timedOut: false; exitCode: number | null; signal: NodeJS.Signals | null }>(
        (resolve) => {
          child.once("exit", (exitCode, signal) => resolve({ timedOut: false, exitCode, signal }));
        },
      ),
      new Promise<{ timedOut: true }>((resolve) =>
        setTimeout(() => resolve({ timedOut: true }), timeoutMs),
      ),
    ]);

    if (exited.timedOut) {
      await killProcessTree(child);
      throw new Error(
        `预期进程非零退出，但 ${timeoutMs}ms 后仍在运行。\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    }

    return {
      exitCode: exited.exitCode,
      signal: exited.signal,
      stdout,
      stderr,
    };
  } finally {
    if (isolatedRegistryDir) {
      fs.rmSync(isolatedRegistryDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  }
}

function startLocalGatewayProxy(options: {
  readonly gatewayPort: number;
  readonly apiPort: number;
  readonly vitePort: number;
}): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = req.url ?? "/";
      const isApi = reqUrl === "/api" || reqUrl.startsWith("/api/") || reqUrl.startsWith("/api?");
      const targetPort = isApi ? options.apiPort : options.vitePort;

      const proxyReq = http.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: reqUrl,
          method: req.method,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${targetPort}`,
          },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        },
      );

      proxyReq.on("error", (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        }
        res.end(`E2E gateway proxy error: ${err.message}`);
      });

      req.pipe(proxyReq, { end: true });
    });

    server.once("error", reject);
    server.listen(options.gatewayPort, "127.0.0.1", () => resolve(server));
  });
}

export interface IsolatedFullStackHandle {
  readonly vault: IsolatedVault;
  readonly apiPort: number;
  readonly vitePort: number;
  readonly gatewayPort: number;
  readonly apiBaseUrl: string;
  readonly webBaseUrl: string;
  readonly server: IsolatedServerHandle;
  getViteLogs: () => string;
  stop: () => Promise<void>;
}

/**
 * Spins up an isolated temp vault + backend server (ephemeral apiPort) +
 * Vite web dev server (ephemeral vitePort) + same-origin local gateway proxy (ephemeral gatewayPort)
 * so /api/* always routes to the isolated backend regardless of Vite proxy defaults.
 * `extraEnv`（M8 起）原样透传给隔离后端（mock AI 端点 env 注入，见 m8-fixtures.ts）。
 */
export async function startIsolatedFullStack(
  options: CreateVaultOptions & {
    readonly extraEnv?: Readonly<Record<string, string>>;
    /**
     * 在隔离库启动前写入自定义播种内容（如旧版 `ontology/ontology.yaml`、笔记预热）。
     * 仅 tests 夹具使用；回调严格局限在该临时库目录内（os.tmpdir() 隔离不变）。
     */
    readonly prepareVault?: (vaultDir: string) => void;
  } = {},
): Promise<IsolatedFullStackHandle> {
  installProcessCleanupHandlers();
  const vault = createIsolatedVault(options);
  options.prepareVault?.(vault.dir);

  let server: IsolatedServerHandle | undefined;
  let viteChild: ChildProcess | undefined;
  let gatewayServer: http.Server | undefined;

  try {
    const [apiPort, vitePort, gatewayPort] = await Promise.all([
      allocateFreePort(),
      allocateFreePort(),
      allocateFreePort(),
    ]);

    server = await startIsolatedServer({
      vaultDir: vault.dir,
      port: apiPort,
      extraEnv: options.extraEnv,
    });

    const viteCli = resolveViteCli();
    const viteLogs: string[] = [];
    viteChild = spawn(
      process.execPath,
      [viteCli, "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"],
      {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          CHEESES_API_TARGET: `http://127.0.0.1:${apiPort}`,
          VITE_API_TARGET: `http://127.0.0.1:${apiPort}`,
        },
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const appendViteLog = (prefix: string, buf: Buffer): void => {
      viteLogs.push(`[${prefix}] ${buf.toString("utf8")}`);
      if (viteLogs.length > 200) {
        viteLogs.shift();
      }
    };
    viteChild.stdout?.on("data", (buf: Buffer) => appendViteLog("vite:out", buf));
    viteChild.stderr?.on("data", (buf: Buffer) => appendViteLog("vite:err", buf));

    const getViteLogs = (): string => viteLogs.join("");

    await waitForHttpReady(`http://127.0.0.1:${vitePort}/`, viteChild, getViteLogs, 25_000);

    gatewayServer = await startLocalGatewayProxy({ gatewayPort, apiPort, vitePort });

    let stopped = false;
    const stop = async (): Promise<void> => {
      if (stopped) {
        return;
      }
      stopped = true;
      activeCleanups.delete(stop);

      if (gatewayServer) {
        gatewayServer.closeAllConnections?.();
        await new Promise<void>((resolve) => gatewayServer?.close(() => resolve()));
      }
      if (viteChild) {
        await killProcessTree(viteChild);
      }
      if (server) {
        await server.stop();
      }
      vault.cleanup();
    };
    activeCleanups.add(stop);

    return {
      vault,
      apiPort,
      vitePort,
      gatewayPort,
      apiBaseUrl: `http://127.0.0.1:${apiPort}`,
      webBaseUrl: `http://127.0.0.1:${gatewayPort}`,
      server,
      getViteLogs,
      stop,
    };
  } catch (err) {
    if (gatewayServer) {
      await new Promise<void>((resolve) => gatewayServer?.close(() => resolve()));
    }
    if (viteChild) {
      await killProcessTree(viteChild);
    }
    if (server) {
      await server.stop();
    }
    vault.cleanup();
    throw err;
  }
}

/**
 * Red-team assertion: API responses MUST NEVER leak host temporary or absolute vault paths
 * (docs/04 §三, docs/03 §7.1.2).
 */
export function assertNoPathLeakage(
  payload: unknown,
  vault: Pick<IsolatedVault, "dir" | "realDir">,
  context: string,
): void {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  const expandForms = (raw: string): string[] =>
    raw ? [raw, raw.replace(/\\/g, "\\\\"), raw.replace(/\\/g, "/")] : [];
  const forbiddenSubstrings = Array.from(
    new Set([
      ...expandForms(vault.dir),
      ...expandForms(vault.realDir),
      "/var/folders",
      "/private/var/folders",
      "/tmp/",
      "\\AppData\\Local\\Temp",
      "\\\\AppData\\\\Local\\\\Temp",
      "/AppData/Local/Temp",
    ]),
  ).filter((s) => s.length > 0);

  for (const needle of forbiddenSubstrings) {
    if (serialized.includes(needle)) {
      throw new Error(
        `[路径泄露红线失败] ${context} 响应体泄露了绝对路径片段 "${needle}"。\n响应摘要: ${serialized.slice(0, 500)}`,
      );
    }
  }
}
