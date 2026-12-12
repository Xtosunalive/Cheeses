import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SERVER_DIST = path.resolve(REPO_ROOT, "apps/server/dist/index.js");
const SMOKE_PORT = Number(process.env.SMOKE_PORT || "3799");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  if (!fs.existsSync(SERVER_DIST)) {
    throw new Error(`Missing built server entry: ${SERVER_DIST}. Run "pnpm build" first.`);
  }

  const smokeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-smoke-vault-"));
  const smokeVault = path.join(smokeRoot, "vault");
  const smokeRegistry = path.join(smokeRoot, "libraries.json");
  fs.mkdirSync(smokeVault, { recursive: true });
  const child = spawn(process.execPath, [SERVER_DIST], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CHEESES_LIBRARY_DIR: smokeVault,
      CHEESES_LIBRARY_REGISTRY_PATH: smokeRegistry,
      CHEESES_AUTH_MODE: "disabled_local_only",
      HOST: "127.0.0.1",
      PORT: String(SMOKE_PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout?.on("data", (chunk) => {
    logs += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString("utf8");
  });

  try {
    let healthy = false;
    for (let i = 0; i < 60; i += 1) {
      if (child.exitCode !== null) {
        throw new Error(`dist server exited prematurely (${child.exitCode}). Logs:\n${logs}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${SMOKE_PORT}/api/auth/status`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // Server still booting
      }
      await sleep(500);
    }

    if (!healthy) {
      throw new Error(
        `dist server failed to become healthy on isolated port ${SMOKE_PORT}. Logs:\n${logs}`,
      );
    }
    console.log("dist server healthy on isolated vault & port (GET /api/auth/status OK)");
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(3000).then(() => {
          if (child.exitCode === null) {
            child.kill("SIGKILL");
          }
        }),
      ]);
    }
    fs.rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
