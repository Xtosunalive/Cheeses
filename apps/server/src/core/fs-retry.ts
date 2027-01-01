import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";

const RETRYABLE_FS_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

function isRetryableFsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && RETRYABLE_FS_CODES.has(code);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Bounded retry wrapper for `fs.renameSync` to tolerate transient Windows
 * `EBUSY`/`EPERM`/`EACCES` locks (e.g. antivirus, indexer, recently closed SQLite WAL).
 */
export function renameSyncWithRetry(src: string, dest: string, maxRetries = 8): void {
  let attempt = 0;
  while (true) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if (process.platform !== "win32" || !isRetryableFsError(err) || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      sleepSync(25 * attempt);
    }
  }
}

/**
 * Bounded retry wrapper for `fs.rmSync` on Windows transient file locks.
 */
export function rmSyncWithRetry(target: string, options: fs.RmOptions = {}): void {
  fs.rmSync(target, {
    maxRetries: process.platform === "win32" ? 10 : 0,
    retryDelay: 50,
    ...options,
  });
}

/**
 * Applies POSIX `0600` mode on Unix; on Windows (`win32`), POSIX mode bits are
 * not supported by NTFS (security relies on user directory ACL per ADR-108).
 */
export function chmod0600BestEffort(filePath: string): void {
  if (process.platform === "win32") {
    return;
  }
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Filesystems without POSIX chmod support should not block atomic writes
  }
}

interface TestSqliteHandleEntry {
  readonly dbPath: string;
  readonly close: () => void;
}
type TestCleanupRegistry = Set<TestSqliteHandleEntry>;
const TEST_SQLITE_CLOSE_HOOKS_KEY = "__cheesesTestSqliteCloseHooks";

/**
 * Registers an idempotent SQLite close callback invoked by `vitest.setup.ts`
 * before cleaning temporary vaults (no-op outside Vitest).
 */
export function registerTestSqliteHandle(closeFn: () => void, dbPath = ""): void {
  const registry = (globalThis as Record<string, unknown>)[TEST_SQLITE_CLOSE_HOOKS_KEY] as
    | TestCleanupRegistry
    | undefined;
  if (registry) {
    registry.add({ dbPath, close: closeFn });
  }
}

export interface LibraryLockHandle {
  readonly lockPath: string;
  readonly release: () => void;
}

interface LibraryLockPayload {
  readonly pid: number;
  readonly hostname: string;
  readonly started_at: string;
  readonly token: string;
}

function isLocalProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return code === "EPERM";
  }
}

function tryReadLockPayload(lockPath: string): LibraryLockPayload | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<LibraryLockPayload>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.hostname === "string" &&
      typeof parsed.token === "string"
    ) {
      return {
        pid: parsed.pid,
        hostname: parsed.hostname,
        started_at: typeof parsed.started_at === "string" ? parsed.started_at : "",
        token: parsed.token,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 跨进程库级排他锁（`.cheeses/server.lock`）：
 * - 使用 `wx` 原子排他创建，防双实例并发写穿真身与哈希审计链；
 * - 若发现同主机已退出进程的僵尸锁则自动回收重试；
 * - 若锁仍由存活进程或另一台主机持有则 fail-closed 抛 `409 LIBRARY_CONFLICT`；
 * - 释放时核对 `token`，绝不误删其他进程的锁文件。
 */
export function acquireLibraryLock(
  libraryRealDir: string,
  options?: { readonly pid?: number; readonly hostname?: string },
): LibraryLockHandle {
  const cheesesDir = path.join(libraryRealDir, ".cheeses");
  fs.mkdirSync(cheesesDir, { recursive: true });
  const lockPath = path.join(cheesesDir, "server.lock");
  const pid = options?.pid ?? process.pid;
  const hostname = options?.hostname ?? os.hostname();
  const token = crypto.randomUUID();
  const payload: LibraryLockPayload = {
    pid,
    hostname,
    started_at: new Date().toISOString(),
    token,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(lockPath, `${JSON.stringify(payload, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      chmod0600BestEffort(lockPath);
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        const current = tryReadLockPayload(lockPath);
        if (current && current.token === token) {
          rmSyncWithRetry(lockPath, { force: true });
        }
      };
      registerTestSqliteHandle(release, lockPath);
      return { lockPath, release };
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code !== "EEXIST") throw err;
      const existing = tryReadLockPayload(lockPath);
      const isStale =
        existing !== null && existing.hostname === hostname && !isLocalProcessAlive(existing.pid);
      if (isStale && attempt === 0) {
        // 原子重命名抢占僵尸锁，防止并发进程互相 unlink 刚创建的新存活锁（TOCTOU 防护）
        const staleClaimPath = `${lockPath}.stale.${token}`;
        try {
          fs.renameSync(lockPath, staleClaimPath);
          rmSyncWithRetry(staleClaimPath, { force: true });
        } catch (renameErr) {
          const renameCode = (renameErr as { code?: unknown } | null)?.code;
          if (renameCode !== "ENOENT") {
            throw renameErr;
          }
        }
        continue;
      }
      const holder = existing
        ? `${existing.hostname} (PID ${existing.pid})`
        : "未知进程（锁文件已存在）";
      throw new CheesesError(
        409,
        "LIBRARY_CONFLICT",
        `该知识库已被另一运行中的 cheeses 实例占用（${holder}），已拒绝重复打开以防数据与审计链损坏。`,
        {
          remediation:
            "请先关闭正在使用该知识库的 cheeses 实例；如确认无运行中进程，可检查并移除 .cheeses/server.lock 后重试。",
        },
      );
    }
  }
  throw new CheesesError(409, "LIBRARY_CONFLICT", "无法获取知识库排他锁，请稍后重试。");
}
