import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach } from "vitest";

const createdTempDirs = new Set<string>();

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
    createdTempDirs.delete(realDir);
    fs.rmSync(realDir, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 10 : 0,
      retryDelay: 50,
    });
  };

  return { dir, realDir, cleanup };
}

// Force CHEESES_LIBRARY_DIR during Vitest execution to an isolated os.tmpdir() directory
// so tests can never accidentally read or mutate any real user notes directory.
const defaultSuiteVault = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-vitest-default-"));
const defaultSuiteVaultReal = fs.realpathSync(defaultSuiteVault);
process.env.CHEESES_LIBRARY_DIR = defaultSuiteVaultReal;

afterEach(() => {
  for (const dir of [...createdTempDirs]) {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 10 : 0,
      retryDelay: 50,
    });
    createdTempDirs.delete(dir);
  }
  process.env.CHEESES_LIBRARY_DIR = defaultSuiteVaultReal;
});

afterAll(() => {
  for (const dir of [...createdTempDirs]) {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 10 : 0,
      retryDelay: 50,
    });
    createdTempDirs.delete(dir);
  }
  fs.rmSync(defaultSuiteVaultReal, {
    recursive: true,
    force: true,
    maxRetries: process.platform === "win32" ? 10 : 0,
    retryDelay: 50,
  });
});
