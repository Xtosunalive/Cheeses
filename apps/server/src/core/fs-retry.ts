import fs from "node:fs";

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
