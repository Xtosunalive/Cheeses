import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS, CheesesError } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { loadServerConfig } from "../../src/boot/config.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import { LocalSecurityManager } from "../../src/core/local-security.js";
import { assertAiEndpointEgressAllowed } from "../../src/domains/ai/model-config.js";
import { PiiGuard } from "../../src/domains/ai/pii-guard.js";

const tempDirs: string[] = [];
const closeCallbacks: Array<() => void> = [];

function trackAppServices(services: ReturnType<typeof createApp>["services"]): void {
  closeCallbacks.push(() => {
    services.vectors.close();
    if ("close" in services.store && typeof services.store.close === "function") {
      services.store.close();
    }
    services.collab.close();
  });
}

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-sec-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "sample.md"), "# Sample\n\nHello cheeses.\n", "utf8");
  return dir;
}

afterEach(() => {
  Reflect.deleteProperty(process.env, "CHEESES_BACKUP_MAX_BYTES");
  while (closeCallbacks.length > 0) {
    closeCallbacks.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      rmSyncWithRetry(dir, { recursive: true, force: true });
    }
  }
});

describe("PR-1 security & compliance hardening", () => {
  it("blocks cross-origin writes and non-JSON Content-Type in required auth mode, and sets security headers", async () => {
    const vaultDir = makeTempVault();
    const { app, services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "required",
      watcherEnabled: false,
      bootstrapToken: "boot-test-token",
    });
    trackAppServices(services);
    await services.system.initializeOnBoot();

    const crossOriginRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: {
        host: "127.0.0.1:3100",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        bootstrap_token: "boot-test-token",
        username: "admin",
        password: "Password123!",
        name: "Admin",
      }),
    });
    expect(crossOriginRes.status).toBe(403);
    expect(crossOriginRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(crossOriginRes.headers.get("x-frame-options")).toBe("DENY");
    expect(crossOriginRes.headers.get("referrer-policy")).toBe("no-referrer");

    const textPlainRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: {
        host: "127.0.0.1:3100",
        origin: "http://127.0.0.1:3100",
        "content-type": "text/plain",
      },
      body: JSON.stringify({
        bootstrap_token: "boot-test-token",
        username: "admin",
        password: "Password123!",
        name: "Admin",
      }),
    });
    expect(textPlainRes.status).toBe(422);

    const okRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: {
        host: "127.0.0.1:3100",
        origin: "http://127.0.0.1:3100",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        bootstrap_token: "boot-test-token",
        username: "admin",
        password: "Password123!",
        name: "Admin",
      }),
    });
    expect(okRes.status).toBe(200);
  });

  it("ignores spoofed X-Forwarded-For by default and honors forwarded headers when CHEESES_TRUST_PROXY=true", async () => {
    const vaultDir = makeTempVault();
    const defaultCfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vaultDir,
      CHEESES_AUTH_MODE: "required",
    });
    expect(defaultCfg.trustProxy).toBe(false);

    const { app, services } = createApp({
      libraryRealDir: vaultDir,
      config: defaultCfg,
      watcherEnabled: false,
      bootstrapToken: "boot-test-token",
    });
    trackAppServices(services);
    await services.system.initializeOnBoot();

    await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: "boot-test-token",
        username: "owner",
        password: "Password123!",
        name: "Owner",
      }),
    });

    for (let i = 0; i < 10; i += 1) {
      const failRes = await app.request(API_PATHS.AUTH_LOGIN, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ username: "owner", password: "wrong-password" }),
      });
      expect(failRes.status).toBe(401);
    }

    const blockedRes = await app.request(API_PATHS.AUTH_LOGIN, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.250",
      },
      body: JSON.stringify({ username: "owner", password: "wrong-password" }),
    });
    expect(blockedRes.status).toBe(429);

    // Positive branch: CHEESES_TRUST_PROXY=true honors X-Forwarded-Proto & X-Forwarded-For
    const vaultDir2 = makeTempVault();
    const proxyCfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vaultDir2,
      CHEESES_AUTH_MODE: "required",
      CHEESES_TRUST_PROXY: "true",
      CHEESES_COOKIE_SECURE: "auto",
    });
    expect(proxyCfg.trustProxy).toBe(true);
    const proxyApp = createApp({
      libraryRealDir: vaultDir2,
      config: proxyCfg,
      watcherEnabled: false,
      bootstrapToken: "boot-proxy-token",
    });
    trackAppServices(proxyApp.services);
    await proxyApp.services.system.initializeOnBoot();
    const bootRes = await proxyApp.app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "198.51.100.10",
      },
      body: JSON.stringify({
        bootstrap_token: "boot-proxy-token",
        username: "owner",
        password: "Password123!",
        name: "Owner",
      }),
    });
    expect(bootRes.status).toBe(200);
    expect(bootRes.headers.get("set-cookie")).toContain("Secure");
  });

  it("rejects oversized backup uploads (including chunked streams without Content-Length) with 422 BACKUP_INVALID", async () => {
    const vaultDir = makeTempVault();
    process.env.CHEESES_BACKUP_MAX_BYTES = "32";
    const { app, services } = createApp({
      libraryRealDir: vaultDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    trackAppServices(services);
    await services.system.initializeOnBoot();

    const res = await app.request(API_PATHS.BACKUP_RESTORE_CHECK, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array(64),
    });
    expect(res.status).toBe(422);

    let chunksRead = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead += 1;
        if (chunksRead <= 10) {
          controller.enqueue(new Uint8Array(20));
        } else {
          controller.close();
        }
      },
    });
    const streamReq = new Request(`http://127.0.0.1:3100${API_PATHS.BACKUP_RESTORE_CHECK}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const streamRes = await app.request(streamReq);
    expect(streamRes.status).toBe(422);
    expect(chunksRead).toBeLessThan(10);
  });

  it("blocks cloud metadata SSRF unconditionally and private/loopback endpoints when CHEESES_BLOCK_PRIVATE_AI_ENDPOINTS=true", async () => {
    await expect(
      assertAiEndpointEgressAllowed("http://169.254.169.254/latest/meta-data/", {}),
    ).rejects.toThrowError(CheesesError);
    await expect(
      assertAiEndpointEgressAllowed("http://[::ffff:169.254.169.254]/v1", {}),
    ).rejects.toThrowError(CheesesError);

    await expect(
      assertAiEndpointEgressAllowed("http://127.0.0.1:11434/v1", {}),
    ).resolves.toBeUndefined();

    const strictEnv = { CHEESES_BLOCK_PRIVATE_AI_ENDPOINTS: "true" };
    await expect(
      assertAiEndpointEgressAllowed("http://127.0.0.1:11434/v1", strictEnv),
    ).rejects.toThrowError(CheesesError);
    await expect(
      assertAiEndpointEgressAllowed("http://localhost:11434/v1", strictEnv),
    ).rejects.toThrowError(CheesesError);
    await expect(
      assertAiEndpointEgressAllowed("http://10.0.0.5:8080/v1", strictEnv),
    ).rejects.toThrowError(CheesesError);
    await expect(
      assertAiEndpointEgressAllowed("http://192.168.1.10:8080/v1", strictEnv),
    ).rejects.toThrowError(CheesesError);
    await expect(
      assertAiEndpointEgressAllowed("https://1.1.1.1/v1", strictEnv),
    ).resolves.toBeUndefined();
  });

  it("redacts and reversibly restores PEM private keys and Luhn-valid bank cards without flagging invalid numbers", () => {
    const vaultDir = makeTempVault();
    const guard = new PiiGuard(new LocalSecurityManager(vaultDir));
    const pem =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----";
    const sample = `Key:\n${pem}\nCard: 6222020200000000014\nOrder: 6222020200000000015`;
    const decision = guard.guard(sample, "https://api.openai.com/v1");
    expect(decision.action).toBe("redact");
    expect(decision.text).toContain("[REDACTED_PRIVATE_KEY]");
    expect(decision.text).toContain("[REDACTED_BANK_CARD]");
    expect(decision.text).not.toContain("MIIEvQIBADAN");
    expect(decision.text).not.toContain("6222020200000000014");
    expect(decision.text).toContain("6222020200000000015");

    let restored = decision.text;
    for (const entry of decision.restore_map) {
      restored = restored.replaceAll(entry.placeholder, entry.original);
    }
    expect(restored).toBe(sample);
  });
});
