import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach } from "vitest";

interface TestSqliteHandleEntry {
  readonly dbPath: string;
  readonly close: () => void;
}

const GLOBAL_KEYS = {
  tempDirs: "__cheesesVitestTempDirs",
  sqliteCloseHooks: "__cheesesTestSqliteCloseHooks",
  defaultVault: "__cheesesVitestDefaultVault",
  defaultRegistry: "__cheesesVitestDefaultRegistry",
} as const;

const g = globalThis as Record<string, unknown>;

const createdTempDirs = (g[GLOBAL_KEYS.tempDirs] as Set<string> | undefined) ?? new Set<string>();
g[GLOBAL_KEYS.tempDirs] = createdTempDirs;

const testSqliteCloseHooks =
  (g[GLOBAL_KEYS.sqliteCloseHooks] as Set<TestSqliteHandleEntry> | undefined) ??
  new Set<TestSqliteHandleEntry>();
g[GLOBAL_KEYS.sqliteCloseHooks] = testSqliteCloseHooks;

export function closeSqliteHandlesInDir(dir: string): void {
  const hooks = g[GLOBAL_KEYS.sqliteCloseHooks] as Set<TestSqliteHandleEntry> | undefined;
  if (!hooks) return;
  const resolvedDir = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  const prefix =
    process.platform === "win32"
      ? `${resolvedDir.toLowerCase()}${path.sep}`
      : `${resolvedDir}${path.sep}`;
  for (const entry of [...hooks]) {
    const cmpPath = process.platform === "win32" ? entry.dbPath.toLowerCase() : entry.dbPath;
    if (cmpPath.startsWith(prefix)) {
      try {
        entry.close();
      } catch {
        // Handle already closed or disposed
      }
      hooks.delete(entry);
    }
  }
}

function closeAllRegisteredSqliteHandles(): void {
  const hooks = g[GLOBAL_KEYS.sqliteCloseHooks] as Set<TestSqliteHandleEntry> | undefined;
  if (!hooks) return;
  for (const entry of hooks) {
    try {
      entry.close();
    } catch {
      // Handle already closed or disposed
    }
  }
  hooks.clear();
}

function rmDirSafe(dir: string): void {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: process.platform === "win32" ? 10 : 0,
    retryDelay: 50,
  });
}

/**
 * Creates an isolated temporary vault directory strictly under os.tmpdir().
 * All created directories are automatically cleaned up after tests.
 */
export function createTempVault(prefix = "cheeses-test-vault-"): {
  dir: string;
  realDir: string;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const realDir = fs.realpathSync(dir);
  createdTempDirs.add(realDir);

  const cleanup = () => {
    closeSqliteHandlesInDir(realDir);
    createdTempDirs.delete(realDir);
    rmDirSafe(realDir);
  };

  return { dir, realDir, cleanup };
}

// Force CHEESES_LIBRARY_DIR during Vitest execution to an isolated os.tmpdir() directory
// so tests can never accidentally read or mutate any real user notes directory.
let defaultSuiteVaultReal = g[GLOBAL_KEYS.defaultVault] as string | undefined;
if (!defaultSuiteVaultReal) {
  const defaultSuiteVault = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-vitest-default-"));
  defaultSuiteVaultReal = fs.realpathSync(defaultSuiteVault);
  g[GLOBAL_KEYS.defaultVault] = defaultSuiteVaultReal;
}
process.env.CHEESES_LIBRARY_DIR = defaultSuiteVaultReal;

let defaultSuiteRegistryDir = g[GLOBAL_KEYS.defaultRegistry] as string | undefined;
if (!defaultSuiteRegistryDir) {
  defaultSuiteRegistryDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-vitest-reg-"));
  g[GLOBAL_KEYS.defaultRegistry] = defaultSuiteRegistryDir;
}
const defaultSuiteRegistryPath = path.join(defaultSuiteRegistryDir, "libraries.json");
process.env.CHEESES_LIBRARY_REGISTRY_PATH = defaultSuiteRegistryPath;

afterEach(() => {
  closeAllRegisteredSqliteHandles();
  for (const dir of [...createdTempDirs]) {
    rmDirSafe(dir);
    createdTempDirs.delete(dir);
  }
  process.env.CHEESES_LIBRARY_DIR = defaultSuiteVaultReal;
  process.env.CHEESES_LIBRARY_REGISTRY_PATH = defaultSuiteRegistryPath;
});

afterAll(() => {
  closeAllRegisteredSqliteHandles();
  for (const dir of [...createdTempDirs]) {
    rmDirSafe(dir);
    createdTempDirs.delete(dir);
  }
  if (defaultSuiteVaultReal) {
    rmDirSafe(defaultSuiteVaultReal);
  }
  if (defaultSuiteRegistryDir) {
    rmDirSafe(defaultSuiteRegistryDir);
  }
});
