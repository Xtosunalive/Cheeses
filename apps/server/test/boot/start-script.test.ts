import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const START_SH = path.join(REPO_ROOT, "scripts/start.sh");
const START_PS1 = path.join(REPO_ROOT, "scripts/start-windows.ps1");
const SERVER_DIST = path.join(REPO_ROOT, "apps/server/dist/index.js");
const WEB_DIST = path.join(REPO_ROOT, "apps/web/dist/index.html");
const SHARED_DIST = path.join(REPO_ROOT, "packages/shared/dist/index.js");

const hasBuiltDist =
  fs.existsSync(SERVER_DIST) && fs.existsSync(WEB_DIST) && fs.existsSync(SHARED_DIST);

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("无法分配空闲端口")));
        return;
      }
      const port = address.port;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("boot/start-script（一键启动脚本合约与无库欢迎模式启动）", () => {
  it.skipIf(process.platform === "win32")(
    "scripts/start.sh 通过 bash -n 语法校验且具备可执行权限",
    () => {
      expect(() => execFileSync("bash", ["-n", START_SH], { encoding: "utf8" })).not.toThrow();
      const stat = fs.statSync(START_SH);
      expect((stat.mode & 0o111) !== 0).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "scripts/start.sh --help 以退出码 0 输出中文用法说明",
    () => {
      const result = spawnSync("bash", [START_SH, "--help"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("用法");
      expect(result.stdout).toContain("--no-open");
      expect(result.stdout).toContain("--dev");
      expect(result.stdout).toContain("--prod");
    },
  );

  it.skipIf(process.platform === "win32")(
    "scripts/start.sh 传入不存在目录时 fail-closed 退出非 0",
    () => {
      const nonexistent = path.join(os.tmpdir(), `cheeses-nonexistent-${Date.now()}`);
      const result = spawnSync("bash", [START_SH, nonexistent], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain("不存在");
    },
  );

  it("scripts/start-windows.ps1 移除阻塞 Read-Host 且支持 CHEESES_NO_OPEN 与 -NoOpen", () => {
    const content = fs.readFileSync(START_PS1, "utf8");
    expect(content).not.toContain("Read-Host");
    expect(content).toContain("CHEESES_NO_OPEN");
    expect(content).toContain("[switch]$NoOpen");
  });

  it.skipIf(!hasBuiltDist || process.platform === "win32")(
    "scripts/start.sh 无参启动进入 welcome_mode 且 SIGTERM 优雅退出",
    async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-start-script-"));
      const registryPath = path.join(tmpRoot, "libraries.json");
      const port = await allocateFreePort();

      const childEnv: NodeJS.ProcessEnv = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => key !== "CHEESES_LIBRARY_DIR" && key !== "CHEESES_FORCE_BUILD",
        ),
      );
      childEnv.CHEESES_LIBRARY_REGISTRY_PATH = registryPath;
      childEnv.CHEESES_NO_OPEN = "1";
      childEnv.HOST = "127.0.0.1";
      childEnv.PORT = String(port);

      const child = spawn("bash", [START_SH, "--no-open"], {
        cwd: REPO_ROOT,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let logs = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        logs += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        logs += chunk.toString("utf8");
      });

      try {
        let statusBody: { welcome_mode?: boolean } | null = null;
        for (let i = 0; i < 40; i += 1) {
          if (child.exitCode !== null) {
            throw new Error(`start.sh 提前退出 (${child.exitCode})，日志：\n${logs}`);
          }
          try {
            const res = await fetch(`http://127.0.0.1:${port}/api/system/status`);
            if (res.ok) {
              statusBody = (await res.json()) as { welcome_mode?: boolean };
              break;
            }
          } catch {
            // 等待服务端口就绪
          }
          await sleep(250);
        }

        expect(statusBody, `服务未在预期内就绪，日志：\n${logs}`).not.toBeNull();
        expect(statusBody?.welcome_mode).toBe(true);

        const exitCode = await new Promise<number | null>((resolve, reject) => {
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error(`SIGTERM 后超时未退出，日志：\n${logs}`));
          }, 5000);
          child.once("exit", (code) => {
            clearTimeout(timer);
            resolve(code);
          });
          child.kill("SIGTERM");
        });

        expect(exitCode).toBe(0);
      } finally {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
          await sleep(200);
        }
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
    25_000,
  );
});
