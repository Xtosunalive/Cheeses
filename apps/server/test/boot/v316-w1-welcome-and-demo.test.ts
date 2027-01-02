import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  API_PATHS,
  AuthStatusResponseSchema,
  CheesesError,
  ConceptDetailResponseSchema,
  DocumentsTreeResponseSchema,
  GetAccessPolicyResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ListLibrariesResponseSchema,
  MountDemoLibraryResponseSchema,
  RegisterLibraryResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import {
  canEnterWelcomeModePure,
  loadServerConfig,
  resolveAuthModePure,
} from "../../src/boot/config.js";
import { isWelcomeAllowedRequest } from "../../src/boot/welcome-middleware.js";
import { DEMO_CONCEPT_IDS, DEMO_NOTE_TEMPLATES } from "../../src/core/demo-library-templates.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const MCP_STDIO_ENTRY = path.resolve(REPO_ROOT, "apps/server/src/mcp-stdio.ts");
const TSX_LOADER_URL = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

const cleanupDirs: string[] = [];
const appsToClose: Array<ReturnType<typeof createApp>> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const realDir = fs.realpathSync(dir);
  cleanupDirs.push(realDir);
  return realDir;
}

function makeRegistryPath(): string {
  const dir = makeTempDir("cheeses-w1-reg-");
  return path.join(dir, "libraries.json");
}

function sha256File(absPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function snapshotDemoSourceNotes(sandboxDir: string): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const note of DEMO_NOTE_TEMPLATES) {
    const absPath = path.join(sandboxDir, note.relativePath);
    hashes.set(note.relativePath, sha256File(absPath));
  }
  return hashes;
}

async function closeCreatedApp(created: ReturnType<typeof createApp>): Promise<void> {
  if (!created.hasActiveRuntime()) {
    return;
  }
  try {
    await created.services.watcher.close();
  } catch {
    // ignore cleanup error
  }
  try {
    created.services.summaryOnDemand.dispose();
  } catch {
    // ignore cleanup error
  }
  try {
    created.services.embeddingQueue.dispose();
  } catch {
    // ignore cleanup error
  }
  try {
    if ("close" in created.services.store && typeof created.services.store.close === "function") {
      created.services.store.close();
    }
  } catch {
    // ignore cleanup error
  }
  try {
    created.services.documentLinkIndex.clear();
  } catch {
    // ignore cleanup error
  }
  try {
    created.services.collab.close();
  } catch {
    // ignore cleanup error
  }
  try {
    created.releaseLock();
  } catch {
    // ignore cleanup error
  }
}

function trackApp(created: ReturnType<typeof createApp>): ReturnType<typeof createApp> {
  appsToClose.push(created);
  return created;
}

function spawnMcpStdioExpectExit(
  envOverrides: Record<string, string | undefined>,
): Promise<{ exitCode: number | null; output: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER_URL, "--conditions=development", MCP_STDIO_ENTRY],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        child.kill("SIGKILL");
      }
      reject(new Error(`mcp-stdio did not exit within 15s. Output:\n${output}`));
    }, 15_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output });
    });
  });
}

afterEach(async () => {
  for (const appInstance of appsToClose.splice(0).reverse()) {
    await closeCreatedApp(appInstance);
  }
  for (const dir of cleanupDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

describe("v3.16 W1: boot pure guards, Welcome mode, and built-in read-only Demo Library", () => {
  it("evaluates resolveAuthModePure and canEnterWelcomeModePure across all host/proxy/explicit/requireLibrary combinations", () => {
    const loopbackHosts = ["127.0.0.1", "localhost", "::1", "[::1]"] as const;
    const remoteHosts = ["0.0.0.0", "192.168.1.25", "example.com"] as const;

    for (const host of loopbackHosts) {
      expect(resolveAuthModePure({ explicitAuthMode: undefined, host, trustProxy: false })).toBe(
        "disabled_local_only",
      );
      expect(
        resolveAuthModePure({ explicitAuthMode: "disabled_local_only", host, trustProxy: false }),
      ).toBe("disabled_local_only");
      expect(resolveAuthModePure({ explicitAuthMode: undefined, host, trustProxy: true })).toBe(
        "required",
      );
      expect(resolveAuthModePure({ explicitAuthMode: "required", host, trustProxy: false })).toBe(
        "required",
      );
      expect(resolveAuthModePure({ explicitAuthMode: "required", host, trustProxy: true })).toBe(
        "required",
      );
      expect(() =>
        resolveAuthModePure({ explicitAuthMode: "disabled_local_only", host, trustProxy: true }),
      ).toThrowError(CheesesError);
    }

    for (const host of remoteHosts) {
      for (const trustProxy of [false, true]) {
        expect(resolveAuthModePure({ explicitAuthMode: undefined, host, trustProxy })).toBe(
          "required",
        );
        expect(resolveAuthModePure({ explicitAuthMode: "required", host, trustProxy })).toBe(
          "required",
        );
        expect(() =>
          resolveAuthModePure({ explicitAuthMode: "disabled_local_only", host, trustProxy }),
        ).toThrowError(CheesesError);
      }
    }

    expect(() =>
      resolveAuthModePure({
        explicitAuthMode: "invalid_mode",
        host: "127.0.0.1",
        trustProxy: false,
      }),
    ).toThrowError(CheesesError);

    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: false,
        authMode: "disabled_local_only",
        host: "127.0.0.1",
        trustProxy: false,
      }),
    ).toBe(true);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: false,
        authMode: "disabled_local_only",
        host: "localhost",
        trustProxy: false,
      }),
    ).toBe(true);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: true,
        hasExplicitLibraryDir: false,
        authMode: "disabled_local_only",
        host: "127.0.0.1",
        trustProxy: false,
      }),
    ).toBe(false);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: true,
        authMode: "disabled_local_only",
        host: "127.0.0.1",
        trustProxy: false,
      }),
    ).toBe(false);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: false,
        authMode: "required",
        host: "127.0.0.1",
        trustProxy: false,
      }),
    ).toBe(false);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: false,
        authMode: "disabled_local_only",
        host: "0.0.0.0",
        trustProxy: false,
      }),
    ).toBe(false);
    expect(
      canEnterWelcomeModePure({
        requireLibrary: false,
        hasExplicitLibraryDir: false,
        authMode: "disabled_local_only",
        host: "127.0.0.1",
        trustProxy: true,
      }),
    ).toBe(false);
  });

  it("validates isWelcomeAllowedRequest whitelist strictly", () => {
    expect(isWelcomeAllowedRequest("GET", API_PATHS.AUTH_STATUS)).toBe(true);
    expect(isWelcomeAllowedRequest("get", API_PATHS.SYSTEM_STATUS)).toBe(true);
    expect(isWelcomeAllowedRequest("GET", API_PATHS.LIBRARIES)).toBe(true);
    expect(isWelcomeAllowedRequest("POST", API_PATHS.LIBRARIES)).toBe(true);
    expect(isWelcomeAllowedRequest("post", API_PATHS.LIBRARY_DEMO)).toBe(true);
    expect(isWelcomeAllowedRequest("POST", "/api/libraries/lib-123/switch")).toBe(true);

    expect(isWelcomeAllowedRequest("GET", API_PATHS.CONCEPTS)).toBe(false);
    expect(isWelcomeAllowedRequest("POST", API_PATHS.CONCEPTS)).toBe(false);
    expect(isWelcomeAllowedRequest("GET", API_PATHS.DOCUMENTS_TREE)).toBe(false);
    expect(isWelcomeAllowedRequest("GET", API_PATHS.SEARCH)).toBe(false);
    expect(isWelcomeAllowedRequest("POST", API_PATHS.MCP_HTTP_ENDPOINT)).toBe(false);
    expect(isWelcomeAllowedRequest("GET", API_PATHS.SETTINGS)).toBe(false);
    expect(isWelcomeAllowedRequest("GET", API_PATHS.LIBRARY_DEMO)).toBe(false);
    expect(isWelcomeAllowedRequest("PATCH", "/api/libraries/lib-123")).toBe(false);
    expect(isWelcomeAllowedRequest("DELETE", "/api/libraries/lib-123")).toBe(false);
    expect(isWelcomeAllowedRequest("POST", "/api/libraries/a/b/switch")).toBe(false);
  });

  it("enforces Welcome mode middleware order, 503 LIBRARY_NOT_SELECTED, 403 loopback/proxy guards, broken-dir rollback, and activation transition", async () => {
    const registryPath = makeRegistryPath();
    const config = loadServerConfig({ CHEESES_LIBRARY_REGISTRY_PATH: registryPath });
    expect(config.welcomeMode).toBe(true);

    // createApp rejects omitting libraryRealDir when config lacks safe welcomeMode
    expect(() => createApp({ registryPath })).toThrowError(CheesesError);
    expect(() =>
      createApp({ registryPath, config: { ...config, welcomeMode: false } }),
    ).toThrowError(CheesesError);

    const created = trackApp(createApp({ config, registryPath, watcherEnabled: false }));
    const { app } = created;

    const authStatusRes = await app.request(API_PATHS.AUTH_STATUS);
    expect(authStatusRes.status).toBe(200);
    const authStatus = AuthStatusResponseSchema.parse(await authStatusRes.json());
    expect(authStatus.auth_mode).toBe("disabled_local_only");
    expect(authStatus.authenticated).toBe(true);
    expect(authStatus.account?.username).toBe("local-owner");

    const sysStatusRes = await app.request(API_PATHS.SYSTEM_STATUS);
    expect(sysStatusRes.status).toBe(200);
    const sysStatus = SystemStatusResponseSchema.parse(await sysStatusRes.json());
    expect(sysStatus.welcome_mode).toBe(true);
    expect(sysStatus.is_demo).toBe(false);
    expect(sysStatus.counts).toEqual({
      docs: 0,
      drifted_docs: 0,
      concepts: 0,
      pending_concepts: 0,
      invalid_concepts: 0,
      relations: 0,
    });

    const libsRes = await app.request(API_PATHS.LIBRARIES);
    expect(libsRes.status).toBe(200);
    const libs = ListLibrariesResponseSchema.parse(await libsRes.json());
    expect(libs).toEqual({ active_library_id: null, libraries: [] });

    // Guarded endpoints return 503 LIBRARY_NOT_SELECTED
    for (const req of [
      { method: "GET", url: API_PATHS.CONCEPTS },
      { method: "GET", url: API_PATHS.SEARCH },
      { method: "GET", url: API_PATHS.DOCUMENTS_TREE },
      { method: "POST", url: API_PATHS.CONCEPTS },
      { method: "POST", url: API_PATHS.MCP_HTTP_ENDPOINT },
    ]) {
      const res = await app.request(req.url, { method: req.method });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("LIBRARY_NOT_SELECTED");
    }

    // Loopback + proxy headers run BEFORE WelcomeMiddleware -> 403 even on allowed routes & /mcp
    const guardedTargets = [
      { method: "GET", url: API_PATHS.AUTH_STATUS },
      { method: "GET", url: API_PATHS.SYSTEM_STATUS },
      { method: "GET", url: API_PATHS.LIBRARIES },
      { method: "POST", url: API_PATHS.LIBRARY_DEMO },
      { method: "POST", url: API_PATHS.MCP_HTTP_ENDPOINT },
    ];
    for (const target of guardedTargets) {
      const badHeaderSets: Array<Record<string, string>> = [
        { "x-forwarded-for": "203.0.113.10" },
        { "x-forwarded-host": "evil.example.com" },
        { forwarded: "for=203.0.113.10" },
        { host: "evil.example.com" },
        { origin: "https://evil.example.com" },
      ];
      for (const badHeaders of badHeaderSets) {
        const res = await app.request(target.url, { method: target.method, headers: badHeaders });
        expect(res.status).toBe(403);
      }
    }

    // Register + activate broken directory (.cheeses is a regular file) rolls back libraries.json cleanly
    const brokenDir = makeTempDir("cheeses-broken-vault-");
    fs.writeFileSync(path.join(brokenDir, ".cheeses"), "not-a-directory", "utf8");
    const brokenRes = await app.request(API_PATHS.LIBRARIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: brokenDir, activate: true }),
    });
    expect(brokenRes.status).toBe(500);
    expect(created.hasActiveRuntime()).toBe(false);
    expect(created.registry.getState()).toEqual({ active_library_id: null, libraries: [] });
    const stillWelcomeStatus = SystemStatusResponseSchema.parse(
      await (await app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(stillWelcomeStatus.welcome_mode).toBe(true);
    expect((await app.request(API_PATHS.CONCEPTS)).status).toBe(503);

    // Register + activate valid directory transitions out of Welcome mode
    const validDir = makeTempDir("cheeses-valid-vault-");
    fs.writeFileSync(path.join(validDir, "note.md"), "# Valid Note\n\n[[AlphaConcept]]\n", "utf8");
    const activateRes = await app.request(API_PATHS.LIBRARIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: validDir, display_name: "My Vault", activate: true }),
    });
    expect(activateRes.status).toBe(201);
    const activated = RegisterLibraryResponseSchema.parse(await activateRes.json());
    expect(activated.active_library_id).toBe(activated.library.id);
    expect(created.hasActiveRuntime()).toBe(true);

    const postStatus = SystemStatusResponseSchema.parse(
      await (await app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(postStatus.welcome_mode).toBe(false);
    expect(postStatus.is_demo).toBe(false);

    const conceptsRes = await app.request(API_PATHS.CONCEPTS);
    expect(conceptsRes.status).toBe(200);
    const treeRes = await app.request(API_PATHS.DOCUMENTS_TREE);
    expect(treeRes.status).toBe(200);
    const tree = DocumentsTreeResponseSchema.parse(await treeRes.json());
    expect(tree.total).toBe(1);
  });

  it("mounts Demo Library with 7 notes, 4 concepts (1 source_changed), 3 relations, 3 pending, open passage dirs, SHA-256 immutability, reset, restart recovery & switching", async () => {
    const registryPath = makeRegistryPath();
    const welcomeCfg = loadServerConfig({ CHEESES_LIBRARY_REGISTRY_PATH: registryPath });
    const created = trackApp(
      createApp({ config: welcomeCfg, registryPath, watcherEnabled: false }),
    );
    const { app } = created;

    // 1. Mount Demo Library from Welcome mode
    const mount1Res = await app.request(API_PATHS.LIBRARY_DEMO, { method: "POST" });
    expect(mount1Res.status).toBe(200);
    const mount1 = MountDemoLibraryResponseSchema.parse(await mount1Res.json());
    expect(mount1.library.is_demo).toBe(true);
    const sandbox1Dir = mount1.library.root_path;
    expect(fs.existsSync(sandbox1Dir)).toBe(true);

    const demoStatus = SystemStatusResponseSchema.parse(
      await (await app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(demoStatus.welcome_mode).toBe(false);
    expect(demoStatus.is_demo).toBe(true);
    expect(demoStatus.counts.docs).toBe(7);
    expect(demoStatus.counts.concepts).toBe(4);
    expect(demoStatus.counts.pending_concepts).toBe(3);
    expect(demoStatus.counts.relations).toBe(3);

    const tree = DocumentsTreeResponseSchema.parse(
      await (await app.request(API_PATHS.DOCUMENTS_TREE)).json(),
    );
    expect(tree.total).toBe(7);
    expect(tree.items).toHaveLength(7);

    const certified = ListConceptsResponseSchema.parse(
      await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
    );
    expect(certified.items).toHaveLength(4);
    expect(certified.counts.certified).toBe(4);
    expect(certified.counts.pending).toBe(3);

    const pending = ListConceptsResponseSchema.parse(
      await (await app.request(`${API_PATHS.CONCEPTS}?status=pending`)).json(),
    );
    expect(pending.items).toHaveLength(3);

    const graph = GraphResponseSchema.parse(await (await app.request(API_PATHS.GRAPH)).json());
    expect(graph.edges).toHaveLength(3);

    const rollbackDetail = ConceptDetailResponseSchema.parse(
      await (await app.request(apiPathHelpers.conceptById(DEMO_CONCEPT_IDS.ROLLBACK_PLAN))).json(),
    );
    expect(rollbackDetail.concept.name).toBe("发版回滚预案");
    expect(rollbackDetail.freshness).toBe("source_changed");
    expect(rollbackDetail.evidence[0]?.freshness).toBe("source_changed");

    const demoPolicy = GetAccessPolicyResponseSchema.parse(
      await (await app.request(API_PATHS.SETTINGS_ACCESS_POLICY)).json(),
    );
    expect(demoPolicy.access_policy.passage_exposure?.enabled).toBe(true);
    expect(demoPolicy.access_policy.passage_exposure?.allowed_dir_prefixes).toEqual([
      "工程复盘",
      "运维手册",
      "架构笔记",
    ]);

    // 2. Verify every source .md note SHA-256 is untouched after boot + scan + concept creation
    const hashesBefore = snapshotDemoSourceNotes(sandbox1Dir);
    const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
    expect(scanRes.status).toBe(200);
    ScanLibraryResponseSchema.parse(await scanRes.json());

    const createConceptRes = await app.request(API_PATHS.CONCEPTS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "沙盒临时概念",
        summary: "仅用于验证示例库二次挂载时被重置清理。",
        key_points: ["验证重置语义"],
      }),
    });
    expect(createConceptRes.status).toBe(200);

    const hashesAfter = snapshotDemoSourceNotes(sandbox1Dir);
    expect(hashesAfter).toEqual(hashesBefore);

    // 3. Second POST /api/libraries/demo resets to a fresh clean sandbox and cleans old sandbox
    const mount2Res = await app.request(API_PATHS.LIBRARY_DEMO, { method: "POST" });
    expect(mount2Res.status).toBe(200);
    const mount2 = MountDemoLibraryResponseSchema.parse(await mount2Res.json());
    const sandbox2Dir = mount2.library.root_path;
    expect(sandbox2Dir).not.toBe(sandbox1Dir);
    expect(fs.existsSync(sandbox1Dir)).toBe(false);
    expect(fs.existsSync(sandbox2Dir)).toBe(true);

    const libsAfterReset = ListLibrariesResponseSchema.parse(
      await (await app.request(API_PATHS.LIBRARIES)).json(),
    );
    expect(libsAfterReset.libraries.filter((l) => l.is_demo === true)).toHaveLength(1);

    const certifiedAfterReset = ListConceptsResponseSchema.parse(
      await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
    );
    expect(certifiedAfterReset.items).toHaveLength(4);
    expect(certifiedAfterReset.items.some((c) => c.name === "沙盒临时概念")).toBe(false);

    // 4. Restart recovery while active on demo recovers demo cleanly with is_demo=true
    await closeCreatedApp(created);
    const recoveredCfg = loadServerConfig({ CHEESES_LIBRARY_REGISTRY_PATH: registryPath });
    expect(recoveredCfg.welcomeMode).toBe(false);
    expect(recoveredCfg.libraryRealDir).toBe(sandbox2Dir);

    const recoveredApp = trackApp(
      createApp({
        libraryRealDir: recoveredCfg.libraryRealDir,
        config: recoveredCfg,
        registryPath,
        watcherEnabled: false,
      }),
    );
    await recoveredApp.services.system.initializeOnBoot();
    const recoveredStatus = SystemStatusResponseSchema.parse(
      await (await recoveredApp.app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(recoveredStatus.welcome_mode).toBe(false);
    expect(recoveredStatus.is_demo).toBe(true);
    expect(recoveredStatus.counts.docs).toBe(7);

    // 5. Broken-dir register+activate from demo keeps demo active with zero side effects
    const brokenFromDemoDir = makeTempDir("cheeses-broken-from-demo-");
    fs.writeFileSync(path.join(brokenFromDemoDir, ".cheeses"), "file-blocks-sqlite", "utf8");
    const brokenActivate = await recoveredApp.app.request(API_PATHS.LIBRARIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: brokenFromDemoDir, activate: true }),
    });
    expect(brokenActivate.status).toBe(500);
    const statusStillDemo = SystemStatusResponseSchema.parse(
      await (await recoveredApp.app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(statusStillDemo.is_demo).toBe(true);
    expect(recoveredApp.registry.getActiveLibrary()?.id).toBe(mount2.active_library_id);

    // 6. Switching from demo to regular user vault isolates cleanly and keeps passage_exposure closed
    const userVault = createTempVault("cheeses-user-vault-");
    fs.writeFileSync(path.join(userVault.realDir, "plain.md"), "# User Note\n", "utf8");
    const switchUserRes = await recoveredApp.app.request(API_PATHS.LIBRARIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        root_path: userVault.realDir,
        display_name: "User Vault",
        activate: true,
      }),
    });
    expect(switchUserRes.status).toBe(201);

    const userStatus = SystemStatusResponseSchema.parse(
      await (await recoveredApp.app.request(API_PATHS.SYSTEM_STATUS)).json(),
    );
    expect(userStatus.is_demo).toBe(false);
    expect(userStatus.counts.docs).toBe(1);
    expect(userStatus.counts.concepts).toBe(0);

    const userPolicy = GetAccessPolicyResponseSchema.parse(
      await (await recoveredApp.app.request(API_PATHS.SETTINGS_ACCESS_POLICY)).json(),
    );
    expect(userPolicy.access_policy.passage_exposure?.enabled ?? false).toBe(false);
    expect(userPolicy.access_policy.passage_exposure?.allowed_dir_prefixes ?? []).toEqual([]);
  });

  it("enforces required auth (401 unauthenticated, 403 Contributor) on POST /api/libraries/demo and fails closed for mcp-stdio without library", async () => {
    const vault = createTempVault("cheeses-req-demo-");
    const registryPath = makeRegistryPath();
    const cfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_LIBRARY_REGISTRY_PATH: registryPath,
      CHEESES_AUTH_MODE: "required",
    });

    const created = trackApp(
      createApp({
        libraryRealDir: vault.realDir,
        registryPath,
        config: cfg,
        bootstrapToken: "demo-bootstrap-secret",
        watcherEnabled: false,
      }),
    );
    await created.services.system.initializeOnBoot();
    const { app } = created;

    // Unauthenticated -> 401
    const unauthRes = await app.request(API_PATHS.LIBRARY_DEMO, { method: "POST" });
    expect(unauthRes.status).toBe(401);

    // Bootstrap owner & create Contributor
    const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: "demo-bootstrap-secret",
        username: "owner-w1",
        password: "Password123!",
        name: "Owner W1",
        email: "owner-w1@example.com",
      }),
    });
    expect(bootRes.status).toBe(200);
    const ownerCookie = bootRes.headers.get("set-cookie")!.split(";")[0]!;

    const orgSyncRes = await app.request(API_PATHS.ORG_SYNC, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        format: "json",
        payload: {
          users: [
            {
              external_ref: "u-w1-contrib",
              name: "李华",
              department: "工程部",
              role_title: "工程师",
              email: "lihua@example.com",
            },
          ],
        },
      }),
    });
    expect(orgSyncRes.status).toBe(200);

    const usersJson = (await (
      await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const contribUser = usersJson.users.find((u) => u.name === "李华")!;

    const accRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        user_id: contribUser.user_id,
        username: "lihua-w1",
        password: "Password123!",
        system_role: "contributor",
      }),
    });
    expect(accRes.status).toBe(200);

    const loginRes = await app.request(API_PATHS.AUTH_LOGIN, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "lihua-w1", password: "Password123!" }),
    });
    expect(loginRes.status).toBe(200);
    const contribCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    // Contributor -> 403 ROLE_FORBIDDEN
    const contribDemoRes = await app.request(API_PATHS.LIBRARY_DEMO, {
      method: "POST",
      headers: { cookie: contribCookie },
    });
    expect(contribDemoRes.status).toBe(403);

    // mcp-stdio entry fails closed when CHEESES_LIBRARY_DIR is missing and registry is empty
    const mcpExit = await spawnMcpStdioExpectExit({
      CHEESES_LIBRARY_DIR: undefined,
      CHEESES_LIBRARY_REGISTRY_PATH: makeRegistryPath(),
    });
    expect(mcpExit.exitCode).not.toBe(0);
    expect(mcpExit.output).toContain("CHEESES_LIBRARY_DIR");
  }, 30_000);
});
