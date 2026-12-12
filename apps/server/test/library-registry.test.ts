import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  CheesesError,
  DeleteLibraryResponseSchema,
  ListLibrariesResponseSchema,
  RegisterLibraryResponseSchema,
  SwitchLibraryResponseSchema,
  UpdateLibraryResponseSchema,
} from "@cheeses/shared";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../vitest.setup.js";
import { createApp } from "../src/app.js";
import { loadServerConfig } from "../src/boot/config.js";
import { createLibrarySwitchGate } from "../src/boot/library-switch-gate.js";
import { LibraryRegistry, resolveDefaultRegistryPath } from "../src/core/library-registry.js";
import { DiscoveryJobRunner } from "../src/domains/ai/index.js";

const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return fs.realpathSync(dir);
}

function makeRegistryPath(): string {
  const dir = makeTempDir("cheeses-reg-");
  return path.join(dir, "libraries.json");
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("LibraryRegistry & multi-library hot switching (v3.4)", () => {
  it("resolves default registry path from env override or ~/.cheeses/libraries.json", () => {
    const custom = path.join(os.tmpdir(), "custom-reg.json");
    expect(resolveDefaultRegistryPath({ CHEESES_LIBRARY_REGISTRY_PATH: custom })).toBe(custom);
    expect(resolveDefaultRegistryPath({})).toBe(
      path.join(os.homedir(), ".cheeses", "libraries.json"),
    );
  });

  it("registers v3.3 vault & plain markdown dir, switches, recovers on restart, renames, and unbinds without touching files", async () => {
    const vaultA = createTempVault("cheeses-lib-a-");
    const plainDirB = makeTempDir("cheeses-lib-b-");
    const noteB = path.join(plainDirB, "readme.md");
    fs.writeFileSync(noteB, "# Plain Note\n\nOriginal markdown content.\n", "utf8");
    const noteBHashBefore = sha256File(noteB);

    const registryPath = makeRegistryPath();
    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      // 1. Initial list contains vaultA as active
      const list1Res = await app.request(API_PATHS.LIBRARIES);
      expect(list1Res.status).toBe(200);
      const list1 = ListLibrariesResponseSchema.parse(await list1Res.json());
      expect(list1.libraries).toHaveLength(1);
      expect(list1.active_library_id).toBe(list1.libraries[0]!.id);
      expect(list1.libraries[0]!.root_path).toBe(vaultA.realDir);

      // 2. Register plain markdown dir B (without activating yet)
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: plainDirB, display_name: "Plain B" }),
      });
      expect(regRes.status).toBe(201);
      const regBody = RegisterLibraryResponseSchema.parse(await regRes.json());
      expect(regBody.library.display_name).toBe("Plain B");
      expect(regBody.active_library_id).toBe(list1.libraries[0]!.id);

      // 3. Switch to B
      const switchPath = API_PATHS.LIBRARY_SWITCH.replace(":id", regBody.library.id);
      const switchRes = await app.request(switchPath, { method: "POST" });
      expect(switchRes.status).toBe(200);
      const switchBody = SwitchLibraryResponseSchema.parse(await switchRes.json());
      expect(switchBody.active_library_id).toBe(regBody.library.id);
      expect(switchBody.library.last_opened_at).not.toBeNull();
      expect(services.config.libraryRealDir).toBe(plainDirB);

      // Verify documents in B are indexed
      const treeRes = await app.request(API_PATHS.DOCUMENTS_TREE);
      expect(treeRes.status).toBe(200);
      const treeText = await treeRes.text();
      expect(treeText).toContain("readme.md");

      // 4. Restart recovery from registry JSON (no CHEESES_LIBRARY_DIR)
      const recoveredConfig = loadServerConfig({
        CHEESES_LIBRARY_REGISTRY_PATH: registryPath,
        CHEESES_AUTH_MODE: "disabled_local_only",
      });
      expect(recoveredConfig.libraryRealDir).toBe(plainDirB);

      // 5. Rename A's display_name (JSON only)
      const patchPath = API_PATHS.LIBRARY_BY_ID.replace(":id", list1.libraries[0]!.id);
      const patchRes = await app.request(patchPath, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ display_name: "Renamed A" }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = UpdateLibraryResponseSchema.parse(await patchRes.json());
      expect(patchBody.library.display_name).toBe("Renamed A");

      // 6. Cannot unbind currently active B -> 409 LIBRARY_CONFLICT
      const deleteActiveRes = await app.request(
        API_PATHS.LIBRARY_BY_ID.replace(":id", regBody.library.id),
        { method: "DELETE" },
      );
      expect(deleteActiveRes.status).toBe(409);
      const deleteActiveErr = (await deleteActiveRes.json()) as { error: { code: string } };
      expect(deleteActiveErr.error.code).toBe("LIBRARY_CONFLICT");

      // 7. Unbind inactive A -> 200, then re-register A works
      const deleteARes = await app.request(patchPath, { method: "DELETE" });
      expect(deleteARes.status).toBe(200);
      const deleteABody = DeleteLibraryResponseSchema.parse(await deleteARes.json());
      expect(deleteABody.removed_id).toBe(list1.libraries[0]!.id);
      expect(fs.existsSync(vaultA.realDir)).toBe(true);

      const reregRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultA.realDir }),
      });
      expect(reregRes.status).toBe(201);

      // Plain note B's markdown content is completely untouched
      expect(sha256File(noteB)).toBe(noteBHashBefore);
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("enforces realpath deduplication, parent-child nesting conflict, path traversal 403, and non-existent dir 422 without leaking paths", () => {
    const parentDir = makeTempDir("cheeses-parent-");
    const childDir = path.join(parentDir, "nested-child");
    fs.mkdirSync(childDir);

    const symlinkParent = makeTempDir("cheeses-sym-holder-");
    const symlinkToParent = path.join(symlinkParent, "link-to-parent");
    fs.symlinkSync(parentDir, symlinkToParent);

    const registry = new LibraryRegistry(makeRegistryPath());
    registry.registerLibrary(parentDir, "Parent");

    // Symlink pointing to same realpath -> 409 LIBRARY_CONFLICT
    try {
      registry.registerLibrary(symlinkToParent);
      expect.unreachable("should throw 409");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      const ce = err as CheesesError;
      expect(ce.status).toBe(409);
      expect(ce.code).toBe("LIBRARY_CONFLICT");
      expect(ce.message).not.toContain(parentDir);
    }

    // Child nested inside registered parent -> 409 LIBRARY_CONFLICT
    try {
      registry.registerLibrary(childDir);
      expect.unreachable("should throw 409");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      const ce = err as CheesesError;
      expect(ce.status).toBe(409);
      expect(ce.code).toBe("LIBRARY_CONFLICT");
      expect(ce.message).not.toContain(parentDir);
      expect(ce.message).not.toContain(childDir);
    }

    // Parent enclosing already-registered child -> 409 LIBRARY_CONFLICT
    const registry2 = new LibraryRegistry(makeRegistryPath());
    registry2.registerLibrary(childDir, "Child");
    try {
      registry2.registerLibrary(parentDir);
      expect.unreachable("should throw 409");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      const ce = err as CheesesError;
      expect(ce.status).toBe(409);
      expect(ce.code).toBe("LIBRARY_CONFLICT");
      expect(ce.message).not.toContain(childDir);
    }

    // Path traversal -> 403 PATH_FORBIDDEN
    try {
      registry.registerLibrary(`${parentDir}/../escape`);
      expect.unreachable("should throw 403");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(403);
      expect((err as CheesesError).code).toBe("PATH_FORBIDDEN");
    }

    // Null byte -> 403 PATH_FORBIDDEN
    try {
      registry.registerLibrary(`${parentDir}\0evil`);
      expect.unreachable("should throw 403");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(403);
      expect((err as CheesesError).code).toBe("PATH_FORBIDDEN");
    }

    // Non-existent dir -> 422 VALIDATION_ERROR
    const missingDir = path.join(os.tmpdir(), `cheeses-missing-${crypto.randomUUID()}`);
    try {
      registry.registerLibrary(missingDir);
      expect.unreachable("should throw 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
      expect((err as CheesesError).code).toBe("VALIDATION_ERROR");
      expect((err as CheesesError).message).not.toContain(missingDir);
    }
  });

  it("blocks library switch with 409 DISCOVERY_JOB_ACTIVE when a discovery job is running", async () => {
    const vaultA = createTempVault("cheeses-job-a-");
    const vaultB = createTempVault("cheeses-job-b-");
    const registryPath = makeRegistryPath();

    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir }),
      });
      expect(regRes.status).toBe(201);
      const { library: libB } = RegisterLibraryResponseSchema.parse(await regRes.json());

      const now = new Date().toISOString();
      services.store.discoveryJobs?.insertJob({
        job_id: "job_block_switch",
        run_id: null,
        scope: "incremental_authorized",
        document_id: null,
        status: "running",
        phase: "extracting",
        total_docs: 1,
        committed_docs: 0,
        failed_docs: 0,
        cached_chunks: 0,
        total_chunks: 1,
        pending_concepts_added: 0,
        clusters_added: 0,
        pending_relations_added: 0,
        pii_redacted_count: 0,
        pii_skipped_count: 0,
        filtered_hallucination_count: 0,
        incomplete_batches: 0,
        doc_errors: [],
        error_message: null,
        started_at: now,
        updated_at: now,
        finished_at: null,
      });

      const switchRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libB.id), {
        method: "POST",
      });
      expect(switchRes.status).toBe(409);
      const errBody = (await switchRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("DISCOVERY_JOB_ACTIVE");
      expect(services.config.libraryRealDir).toBe(vaultA.realDir);
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("isolates MCP tokens across library switches (old token rejected 401, new token accepted)", async () => {
    const vaultA = createTempVault("cheeses-mcp-a-");
    const vaultB = createTempVault("cheeses-mcp-b-");
    const registryPath = makeRegistryPath();

    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => {
      server.once("listening", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const domainIdA = services.domains.listDomains().domains[0]?.id ?? "default";
      const issueResA = await fetch(`${baseUrl}${API_PATHS.MCP_TOKENS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "client-a", scoped_domain_ids: [domainIdA] }),
      });
      expect(issueResA.status).toBe(200);
      const tokenA = ((await issueResA.json()) as { token: string }).token;

      // Token A works on A
      const mcpInitPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      });
      const resA1 = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenA}`,
        },
        body: mcpInitPayload,
      });
      expect(resA1.status).toBe(200);

      // Register & activate B
      const regRes = await fetch(`${baseUrl}${API_PATHS.LIBRARIES}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, activate: true }),
      });
      expect(regRes.status).toBe(201);
      expect(services.config.libraryRealDir).toBe(vaultB.realDir);

      const domainIdB = services.domains.listDomains().domains[0]?.id ?? "default";
      const issueResB = await fetch(`${baseUrl}${API_PATHS.MCP_TOKENS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "client-b", scoped_domain_ids: [domainIdB] }),
      });
      expect(issueResB.status).toBe(200);
      const tokenB = ((await issueResB.json()) as { token: string }).token;
      expect(tokenB).not.toBe(tokenA);

      // Old token A rejected with 401 after switching to B
      const resA2 = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenA}`,
        },
        body: mcpInitPayload,
      });
      expect(resA2.status).toBe(401);

      // New token B accepted on B
      const resB = await fetch(`${baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenB}`,
        },
        body: mcpInitPayload,
      });
      expect(resB.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("keeps currentRuntime intact (zero side effects) when switching to a broken target fails", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, display_name: "BrokenTarget" }),
      });
      expect(regRes.status).toBe(201);
      const { library: libB } = (await regRes.json()) as { library: { id: string } };

      // Break target B by replacing .cheeses with a regular file so CollabSqliteEngine.open throws
      fs.rmSync(path.join(vaultB.realDir, ".cheeses"), { recursive: true, force: true });
      fs.writeFileSync(path.join(vaultB.realDir, ".cheeses"), "not-a-directory", "utf8");

      const switchRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libB.id), {
        method: "POST",
      });
      expect(switchRes.status).toBe(500);

      // Current runtime A must still be completely operational
      const statusRes = await app.request(API_PATHS.SYSTEM_STATUS);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as { library_name: string };
      expect(statusJson.library_name).toBe(path.basename(vaultA.realDir));
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("rolls back runtime switch when registry.markActive fails (no split-brain state)", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    const { app, services, registry } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const libAId = registry.getState().active_library_id!;
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, display_name: "VaultB" }),
      });
      expect(regRes.status).toBe(201);
      const { library: libB } = (await regRes.json()) as { library: { id: string } };

      vi.spyOn(registry, "markActive").mockImplementationOnce(() => {
        throw new Error("Simulated registry persist failure");
      });

      const switchRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libB.id), {
        method: "POST",
      });
      expect(switchRes.status).toBe(500);
      expect(registry.getState().active_library_id).toBe(libAId);

      const statusRes = await app.request(API_PATHS.SYSTEM_STATUS);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as { library_name: string };
      expect(statusJson.library_name).toBe(path.basename(vaultA.realDir));
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("rolls back registered entry when register({ activate: true }) fails to switch", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    // Break target B before register+activate
    fs.rmSync(path.join(vaultB.realDir, ".cheeses"), { recursive: true, force: true });
    fs.writeFileSync(path.join(vaultB.realDir, ".cheeses"), "not-a-directory", "utf8");

    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const regAndSwitchRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, activate: true }),
      });
      expect(regAndSwitchRes.status).toBe(500);

      // Registry must not retain the failed entry
      const listRes = await app.request(API_PATHS.LIBRARIES);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { libraries: Array<{ root_path: string }> };
      expect(listJson.libraries.some((l) => l.root_path === vaultB.realDir)).toBe(false);
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("rejects mutating requests carrying a stale X-Cheeses-Library-Id with 409 ACTIVE_LIBRARY_CHANGED", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    const { app, services, registry } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const libAId = registry.getState().active_library_id!;
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          root_path: vaultB.realDir,
          display_name: "VaultB",
          activate: true,
        }),
      });
      expect(regRes.status).toBe(201);

      const staleWrite = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cheeses-library-id": libAId,
        },
        body: JSON.stringify({ name: "ShouldBeBlocked", summary: "Stale tab write" }),
      });
      expect(staleWrite.status).toBe(409);
      const errBody = (await staleWrite.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("ACTIVE_LIBRARY_CHANGED");
      expect(services.store.listConcepts().items.some((c) => c.name === "ShouldBeBlocked")).toBe(
        false,
      );
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("serializes in-flight writes with concurrent library switch so writes never land in the new library", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    const { app, services, registry } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const libAId = registry.getState().active_library_id!;
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, display_name: "VaultB" }),
      });
      expect(regRes.status).toBe(201);
      const { library: libB } = (await regRes.json()) as { library: { id: string } };

      // Pause inside an async Request body stream so the write passes middleware before body parsing finishes
      let releaseBody!: () => void;
      const bodyGate = new Promise<void>((resolve) => {
        releaseBody = resolve;
      });
      const encoder = new TextEncoder();
      const slowBody = new ReadableStream<Uint8Array>({
        async start(controller) {
          await bodyGate;
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                name: "InFlightConceptA",
                summary: "Must land in A only",
                key_points: ["要点一"],
              }),
            ),
          );
          controller.close();
        },
      });

      const writePromise = app.request(
        new Request(`http://127.0.0.1${API_PATHS.CONCEPTS}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-cheeses-library-id": libAId,
          },
          body: slowBody,
          duplex: "half",
        } as RequestInit),
      );

      // Wait a tick so writePromise is inside runWrite, then trigger switch to B
      await new Promise((r) => setTimeout(r, 20));
      const switchPromise = app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libB.id), {
        method: "POST",
      });

      // Allow the in-flight write body to complete; switch must wait for write to finish on A
      await new Promise((r) => setTimeout(r, 20));
      releaseBody();

      const [writeRes, switchRes] = await Promise.all([writePromise, switchPromise]);
      expect(writeRes.status).toBe(200);
      expect(switchRes.status).toBe(200);

      // Vault B (now active) must NOT have InFlightConceptA
      expect(services.store.listConcepts().items.some((c) => c.name === "InFlightConceptA")).toBe(
        false,
      );

      // Switch back to A and verify InFlightConceptA landed in A
      const backRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libAId), {
        method: "POST",
      });
      expect(backRes.status).toBe(200);
      expect(services.store.listConcepts().items.some((c) => c.name === "InFlightConceptA")).toBe(
        true,
      );
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });

  it("registers in-flight write synchronously in the same tick before concurrent switch starts", async () => {
    const gate = createLibrarySwitchGate();
    const events: string[] = [];
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });

    // Fire runWrite and runSwitch in the exact same synchronous tick
    const writeP = gate.runWrite(async () => {
      events.push("write:start");
      await writeGate;
      events.push("write:end");
    });
    const switchP = gate.runSwitch(async (waitForWritesIdle) => {
      events.push("switch:before-wait");
      await waitForWritesIdle();
      events.push("switch:after-wait");
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(events).toEqual(["write:start", "switch:before-wait"]);

    releaseWrite();
    await Promise.all([writeP, switchP]);
    expect(events).toEqual(["write:start", "switch:before-wait", "write:end", "switch:after-wait"]);
  });

  it("re-checks active discovery job after draining in-flight writes (P1)", async () => {
    const vaultA = createTempVault();
    const vaultB = createTempVault();
    const registryPath = makeRegistryPath();

    const { app, services } = createApp({
      libraryRealDir: vaultA.realDir,
      registryPath,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const regRes = await app.request(API_PATHS.LIBRARIES, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, display_name: "VaultB" }),
      });
      expect(regRes.status).toBe(201);
      const { library: libB } = (await regRes.json()) as { library: { id: string } };

      let callCount = 0;
      const spy = vi
        .spyOn(DiscoveryJobRunner.prototype, "assertNoActiveJob")
        .mockImplementation(() => {
          callCount += 1;
          if (callCount >= 2) {
            throw new CheesesError(409, "DISCOVERY_JOB_ACTIVE", "发现作业已启动");
          }
        });

      try {
        const switchRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libB.id), {
          method: "POST",
        });
        expect(switchRes.status).toBe(409);
        expect(callCount).toBe(2);
      } finally {
        spy.mockRestore();
      }
    } finally {
      await services.watcher.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      services.collab.close();
    }
  });
});
