import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  DeleteLibraryResponseSchema,
  GetSettingsResponseSchema,
  ListConceptsResponseSchema,
  ListLibrariesResponseSchema,
  McpTokenCreatedResponseSchema,
  RegisterLibraryResponseSchema,
  SwitchLibraryResponseSchema,
  UpdateLibraryResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedServerHandle,
  assertNoPathLeakage,
  createConceptViaApi,
  createIsolatedVault,
  scanLibraryViaApi,
  sha256File,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";
import { buildChatCompletion } from "./m8-fixtures.js";

function makeTempDir(prefix: string, cleanupDirs: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return fs.realpathSync(dir);
}

function makeRegistryPath(cleanupDirs: string[]): string {
  const dir = makeTempDir("cheeses-e2e-reg-", cleanupDirs);
  return path.join(dir, "libraries.json");
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function callMcpInit(
  baseUrl: string,
  token: string,
): Promise<{ status: number; text: string }> {
  const res = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "e2e-library-switch", version: "1.0.0" },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, text: await res.text() };
}

/** AC-1: 注册 v3.3 库与纯 Markdown 目录、切换、无 CHEESES_LIBRARY_DIR 重启恢复、改名、解绑与无损重注册 */
async function testAc1LifecycleAndRestartRecovery(cleanupDirs: string[]): Promise<void> {
  const vaultA = createIsolatedVault({ seedInitialConcept: true, seedSampleNotes: true });
  const plainDirB = makeTempDir("cheeses-e2e-plain-b-", cleanupDirs);
  const noteBPath = writeTextFile(
    plainDirB,
    "notes/plain-b.md",
    "# Plain B\n\nOriginal markdown bytes.\n",
  );
  const noteBHashBefore = sha256File(noteBPath);
  const registryPath = makeRegistryPath(cleanupDirs);

  let server1: IsolatedServerHandle | undefined;
  let server2: IsolatedServerHandle | undefined;
  try {
    server1 = await startIsolatedServer({
      vaultDir: vaultA.dir,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
    });

    const list1 = await fetchJson<unknown>(`${server1.baseUrl}${API_PATHS.LIBRARIES}`);
    assert.equal(list1.status, 200);
    const parsedList1 = ListLibrariesResponseSchema.parse(list1.body);
    assert.equal(parsedList1.libraries.length, 1);
    const libA = parsedList1.libraries[0];
    assert.ok(libA);
    assert.equal(parsedList1.active_library_id, libA.id);

    const regB = await fetchJson<unknown>(`${server1.baseUrl}${API_PATHS.LIBRARIES}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: plainDirB, display_name: "Plain B" }),
    });
    assert.equal(regB.status, 201);
    const parsedRegB = RegisterLibraryResponseSchema.parse(regB.body);
    assert.equal(parsedRegB.library.display_name, "Plain B");
    assert.equal(parsedRegB.active_library_id, libA.id);

    const switchB = await fetchJson<unknown>(
      `${server1.baseUrl}${API_PATHS.LIBRARY_SWITCH.replace(":id", parsedRegB.library.id)}`,
      { method: "POST" },
    );
    assert.equal(switchB.status, 200);
    const parsedSwitchB = SwitchLibraryResponseSchema.parse(switchB.body);
    assert.equal(parsedSwitchB.active_library_id, parsedRegB.library.id);

    const treeB = await fetchJson<unknown>(`${server1.baseUrl}${API_PATHS.DOCUMENTS_TREE}`);
    assert.equal(treeB.status, 200);
    assert.ok(
      JSON.stringify(treeB.body).includes("plain-b.md"),
      "切换后应索引纯 Markdown 目录的文档",
    );

    await server1.stop();
    server1 = undefined;

    // 不传 CHEESES_LIBRARY_DIR 重启，验证通过 CHEESES_LIBRARY_REGISTRY_PATH 自动恢复上次激活库 B
    server2 = await startIsolatedServer({
      vaultDir: "",
      extraEnv: {
        CHEESES_LIBRARY_DIR: "",
        CHEESES_LIBRARY_REGISTRY_PATH: registryPath,
      },
    });
    const listAfterRestart = ListLibrariesResponseSchema.parse(
      (await fetchJson<unknown>(`${server2.baseUrl}${API_PATHS.LIBRARIES}`)).body,
    );
    assert.equal(listAfterRestart.active_library_id, parsedRegB.library.id);
    const treeAfterRestart = await fetchJson<unknown>(
      `${server2.baseUrl}${API_PATHS.DOCUMENTS_TREE}`,
    );
    assert.equal(treeAfterRestart.status, 200);
    assert.ok(JSON.stringify(treeAfterRestart.body).includes("plain-b.md"));

    // 改名仅改 display_name
    const patchA = await fetchJson<unknown>(
      `${server2.baseUrl}${API_PATHS.LIBRARY_BY_ID.replace(":id", libA.id)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ display_name: "Renamed Vault A" }),
      },
    );
    assert.equal(patchA.status, 200);
    assert.equal(
      UpdateLibraryResponseSchema.parse(patchA.body).library.display_name,
      "Renamed Vault A",
    );

    // 解绑非激活库 A，并可重新登记
    const delA = await fetchJson<unknown>(
      `${server2.baseUrl}${API_PATHS.LIBRARY_BY_ID.replace(":id", libA.id)}`,
      { method: "DELETE" },
    );
    assert.equal(delA.status, 200);
    assert.equal(DeleteLibraryResponseSchema.parse(delA.body).removed_id, libA.id);
    assert.equal(sha256File(noteBPath), noteBHashBefore, "原始 Markdown SHA-256 必须完好无损");

    const reRegA = await fetchJson<unknown>(`${server2.baseUrl}${API_PATHS.LIBRARIES}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: vaultA.realDir }),
    });
    assert.equal(reRegA.status, 201);
  } finally {
    if (server2) await server2.stop();
    if (server1) await server1.stop();
    vaultA.cleanup();
  }
}

/** AC-2: 真实路径/符号链接去重 409、父子嵌套重叠 409、路径穿越 403、不存在目录 422 且不泄露绝对路径 */
async function testAc2PathGuardrails(cleanupDirs: string[]): Promise<void> {
  const parentDir = makeTempDir("cheeses-e2e-parent-", cleanupDirs);
  const childDir = path.join(parentDir, "nested-child");
  fs.mkdirSync(childDir, { recursive: true });
  const symHolder = makeTempDir("cheeses-e2e-sym-", cleanupDirs);
  const symToParent = path.join(symHolder, "symlink-parent");
  fs.symlinkSync(parentDir, symToParent);
  const registryPath = makeRegistryPath(cleanupDirs);

  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: parentDir,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
    });

    const checkRejected = async (
      rootPath: string,
      expectedStatus: number,
      expectedCode: string,
      context: string,
    ): Promise<void> => {
      const res = await fetchJson<unknown>(`${server!.baseUrl}${API_PATHS.LIBRARIES}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: rootPath }),
      });
      assert.equal(res.status, expectedStatus, `${context} 应返回 ${expectedStatus}`);
      const err = ApiErrorEnvelopeSchema.parse(res.body);
      assert.equal(err.error.code, expectedCode, `${context} 错误码应为 ${expectedCode}`);
      assertNoPathLeakage(res.body, { dir: parentDir, realDir: parentDir }, context);
      assert.ok(!err.error.message.includes(childDir), `${context} 不应泄露子目录路径`);
    };

    await checkRejected(symToParent, 409, "LIBRARY_CONFLICT", "符号链接去重");
    await checkRejected(childDir, 409, "LIBRARY_CONFLICT", "父目录已登记时登记子目录");
    await checkRejected(`${parentDir}/../escape`, 403, "PATH_FORBIDDEN", "路径穿越");
    const missingDir = path.join(os.tmpdir(), `cheeses-missing-${crypto.randomUUID()}`);
    await checkRejected(missingDir, 422, "VALIDATION_ERROR", "不存在目录");

    // 反向嵌套：先登记子目录，再尝试登记其父目录 -> 409
    const childOnly = makeTempDir("cheeses-e2e-child-only-", cleanupDirs);
    const grandChild = path.join(childOnly, "sub");
    fs.mkdirSync(grandChild, { recursive: true });
    const regSub = await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.LIBRARIES}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: grandChild }),
    });
    assert.equal(regSub.status, 201);
    await checkRejected(childOnly, 409, "LIBRARY_CONFLICT", "子目录已登记时登记父目录");
  } finally {
    if (server) await server.stop();
  }
}

/** AC-3: 切换后概念列表、FTS5 搜索、图谱、配置与备份导出严格隔离为当前激活库 */
async function testAc3DataIsolation(cleanupDirs: string[]): Promise<void> {
  const vaultA = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  const vaultB = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  writeTextFile(vaultA.dir, "notes/alpha-a.md", "# Alpha Note\n\nTokenAlphaUniqueA。\n");
  writeTextFile(vaultB.dir, "notes/beta-b.md", "# Beta Note\n\nTokenBetaUniqueB。\n");
  const registryPath = makeRegistryPath(cleanupDirs);

  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: vaultA.dir,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
    });
    await scanLibraryViaApi(server.baseUrl);
    await createConceptViaApi(server.baseUrl, {
      name: "ConceptAlphaVaultA",
      summary: "仅属于库 A 的概念 TokenAlphaUniqueA。",
      key_points: ["库 A 要点"],
    });
    const igA = await fetchJson(`${server.baseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path_prefix: "drafts-a" }),
    });
    assert.equal(igA.status, 200);

    const regB = RegisterLibraryResponseSchema.parse(
      (
        await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.LIBRARIES}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ root_path: vaultB.realDir, activate: true }),
        })
      ).body,
    );
    assert.ok(regB.library.id);

    await scanLibraryViaApi(server.baseUrl);
    await createConceptViaApi(server.baseUrl, {
      name: "ConceptBetaVaultB",
      summary: "仅属于库 B 的概念 TokenBetaUniqueB。",
      key_points: ["库 B 要点"],
    });
    const igB = await fetchJson(`${server.baseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path_prefix: "drafts-b" }),
    });
    assert.equal(igB.status, 200);

    // 1. 概念列表仅含 B
    const conceptsRes = ListConceptsResponseSchema.parse(
      (await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.CONCEPTS}`)).body,
    );
    const names = conceptsRes.items.map((c) => c.name);
    assert.ok(names.includes("ConceptBetaVaultB"));
    assert.ok(!names.includes("ConceptAlphaVaultA"));

    // 2. FTS5 搜索仅命中 B
    const searchB = await fetchJson<{ concepts: Array<{ name: string }>; documents: unknown[] }>(
      `${server.baseUrl}${API_PATHS.SEARCH}?q=TokenBetaUniqueB`,
    );
    assert.ok(searchB.body.concepts.length > 0 || searchB.body.documents.length > 0);
    const searchA = await fetchJson<{ concepts: unknown[]; documents: unknown[] }>(
      `${server.baseUrl}${API_PATHS.SEARCH}?q=TokenAlphaUniqueA`,
    );
    assert.equal(searchA.body.concepts.length, 0);
    assert.equal(searchA.body.documents.length, 0);

    // 3. 图谱仅含 B
    const graphText = JSON.stringify((await fetchJson(`${server.baseUrl}${API_PATHS.GRAPH}`)).body);
    assert.ok(graphText.includes("ConceptBetaVaultB"));
    assert.ok(!graphText.includes("ConceptAlphaVaultA"));

    // 4. 配置仅含 B
    const settingsB = GetSettingsResponseSchema.parse(
      (await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.SETTINGS}`)).body,
    );
    assert.ok(settingsB.ignore_paths.some((p) => p.path_prefix.includes("drafts-b")));
    assert.ok(!settingsB.ignore_paths.some((p) => p.path_prefix.includes("drafts-a")));

    // 5. 备份导出仅含 B
    const exportRes = await fetch(`${server.baseUrl}${API_PATHS.BACKUP_EXPORT}`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(exportRes.status, 200);
    const archiveText = zlib
      .gunzipSync(Buffer.from(await exportRes.arrayBuffer()))
      .toString("utf8");
    assert.ok(archiveText.includes("ConceptBetaVaultB"));
    assert.ok(!archiveText.includes("ConceptAlphaVaultA"));
  } finally {
    if (server) await server.stop();
    vaultA.cleanup();
    vaultB.cleanup();
  }
}

/** AC-4: 存在 running 异步发现作业时切库被 409 DISCOVERY_JOB_ACTIVE 拒绝 */
async function testAc4ActiveDiscoveryJobBlocksSwitch(cleanupDirs: string[]): Promise<void> {
  const vaultA = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  const vaultB = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  writeTextFile(vaultA.dir, "notes/job-note.md", "# Job Note\n\n用于触发异步发现作业的笔记。\n");
  const registryPath = makeRegistryPath(cleanupDirs);

  let releaseLlm!: () => void;
  const llmGate = new Promise<void>((resolve) => {
    releaseLlm = resolve;
  });
  let markLlmEntered!: () => void;
  const llmEntered = new Promise<void>((resolve) => {
    markLlmEntered = resolve;
  });

  const gatingLlmServer = http.createServer((_req, res) => {
    markLlmEntered();
    void llmGate.then(() => {
      if (res.writableEnded) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          buildChatCompletion(
            JSON.stringify({ concepts: [], clusters: [], relations: [] }),
            "mock-qwen",
          ),
        ),
      );
    });
  });
  await new Promise<void>((resolve) => {
    gatingLlmServer.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = gatingLlmServer.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind gating LLM server");
  }
  const mockLlmBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: vaultA.dir,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
    });
    await scanLibraryViaApi(server.baseUrl);
    await fetchJson(`${server.baseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        default_model: { base_url: mockLlmBaseUrl, model: "mock-qwen", api_key: "local-mock-key" },
      }),
    });

    const regB = RegisterLibraryResponseSchema.parse(
      (
        await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.LIBRARIES}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ root_path: vaultB.realDir }),
        })
      ).body,
    );

    const startJob = await fetchJson<{ job: { job_id: string; status: string } }>(
      `${server.baseUrl}${API_PATHS.AI_DISCOVERY_JOBS}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "incremental_authorized", force: true }),
      },
    );
    assert.equal(startJob.status, 202);
    assert.equal(startJob.body.job.status, "running");

    await Promise.race([
      llmEntered,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Timed out waiting for discovery job to call mock LLM")),
          10_000,
        ),
      ),
    ]);

    const switchBlocked = await fetchJson<unknown>(
      `${server.baseUrl}${API_PATHS.LIBRARY_SWITCH.replace(":id", regB.library.id)}`,
      { method: "POST" },
    );
    assert.equal(switchBlocked.status, 409);
    const err = ApiErrorEnvelopeSchema.parse(switchBlocked.body);
    assert.equal(err.error.code, "DISCOVERY_JOB_ACTIVE");

    releaseLlm();
    for (let i = 0; i < 30; i += 1) {
      const poll = await fetchJson<{ job: { status: string } | null }>(
        `${server.baseUrl}${API_PATHS.AI_DISCOVERY_JOBS}`,
      );
      if (poll.body.job && poll.body.job.status !== "running") break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const switchAfter = await fetchJson<unknown>(
      `${server.baseUrl}${API_PATHS.LIBRARY_SWITCH.replace(":id", regB.library.id)}`,
      { method: "POST" },
    );
    assert.equal(switchAfter.status, 200);
  } finally {
    releaseLlm();
    if (server) await server.stop();
    gatingLlmServer.closeAllConnections?.();
    await new Promise<void>((resolve) => gatingLlmServer.close(() => resolve()));
    vaultA.cleanup();
    vaultB.cleanup();
  }
}

/** AC-5: 切库后旧库 MCP Token 被拒 (401 MCP_UNAUTHORIZED)，新库 MCP Token 正常工作 */
async function testAc5McpTokenIsolation(cleanupDirs: string[]): Promise<void> {
  const vaultA = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  const vaultB = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
  const registryPath = makeRegistryPath(cleanupDirs);

  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: vaultA.dir,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
    });

    const domainsA = await fetchJson<{ domains: Array<{ id: string }> }>(
      `${server.baseUrl}${API_PATHS.DOMAINS}`,
    );
    const tokenARes = McpTokenCreatedResponseSchema.parse(
      (
        await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.MCP_TOKENS}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "client-a",
            scoped_domain_ids: [domainsA.body.domains[0]!.id],
          }),
        })
      ).body,
    );
    const initA1 = await callMcpInit(server.baseUrl, tokenARes.token);
    assert.equal(initA1.status, 200);

    // 登记并切换到 B
    await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.LIBRARIES}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: vaultB.realDir, activate: true }),
    });

    const domainsB = await fetchJson<{ domains: Array<{ id: string }> }>(
      `${server.baseUrl}${API_PATHS.DOMAINS}`,
    );
    const tokenBRes = McpTokenCreatedResponseSchema.parse(
      (
        await fetchJson<unknown>(`${server.baseUrl}${API_PATHS.MCP_TOKENS}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "client-b",
            scoped_domain_ids: [domainsB.body.domains[0]!.id],
          }),
        })
      ).body,
    );

    // 旧库 A 令牌必须被拒绝，且绝不返回 B 数据
    const initA2 = await callMcpInit(server.baseUrl, tokenARes.token);
    assert.equal(initA2.status, 401);
    const errA2 = ApiErrorEnvelopeSchema.parse(JSON.parse(initA2.text));
    assert.equal(errA2.error.code, "MCP_UNAUTHORIZED");

    // 新库 B 令牌正常通过
    const initB = await callMcpInit(server.baseUrl, tokenBRes.token);
    assert.equal(initB.status, 200);
  } finally {
    if (server) await server.stop();
    vaultA.cleanup();
    vaultB.cleanup();
  }
}

export async function runLibrarySwitchApiSuite(): Promise<void> {
  const cleanupDirs: string[] = [];
  try {
    await testAc1LifecycleAndRestartRecovery(cleanupDirs);
    await testAc2PathGuardrails(cleanupDirs);
    await testAc3DataIsolation(cleanupDirs);
    await testAc4ActiveDiscoveryJobBlocksSwitch(cleanupDirs);
    await testAc5McpTokenIsolation(cleanupDirs);
    console.log("library-switch.api.test.ts: 全部 AC-1 ~ AC-5 断言通过");
  } finally {
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  runLibrarySwitchApiSuite().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
