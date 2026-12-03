import fs from "node:fs";
import path from "node:path";
import { CheesesError, ERROR_REGISTRY, ErrorCodeSchema, SPEC_VERSION } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { validateSpecVersion } from "../../src/core/validator.js";

const SERVER_SRC_DIR = path.resolve(import.meta.dirname, "../../src");

/**
 * Error registry gate (M4 governance, contract 07 §2.3):
 * 1. ERROR_REGISTRY must cover every ErrorCode exactly (no missing, no extra), with
 *   jargon-free user-facing messages.
 * 2. Every `new CheesesError(<status>, "<code>")` literal pair in apps/server/src must
 *   agree with the registry status — any drift turns this test red.
 * 3. A real thrown core error (UNSUPPORTED_SPEC_VERSION) must carry the registry status.
 */

const CHEESES_ERROR_PAIR_RE = /new\s+CheesesError\s*\(\s*(\d{3})\s*,\s*"([A-Z_]+)"/g;

const FORBIDDEN_JARGON = ["sha256", "VAL-", "ReadModel", "FTS5", "SQLite"] as const;

function collectServerSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectServerSourceFiles(abs));
    } else if (entry.isFile() && /\.ts$/.test(entry.name)) {
      results.push(abs);
    }
  }
  return results.sort();
}

describe("error registry (ErrorCode -> HTTP status & user message SSOT)", () => {
  it("covers every ErrorCode exactly once with a sane status and jargon-free message", () => {
    const registryKeys = Object.keys(ERROR_REGISTRY).sort();
    const enumKeys = [...ErrorCodeSchema.options].sort();
    expect(registryKeys).toEqual(enumKeys);

    for (const [code, entry] of Object.entries(ERROR_REGISTRY)) {
      expect(Number.isInteger(entry.status), `${code} status must be an integer`).toBe(true);
      expect(entry.status, `${code} status must be 4xx/5xx`).toBeGreaterThanOrEqual(400);
      expect(entry.status, `${code} status must be 4xx/5xx`).toBeLessThan(600);
      expect(entry.userMessage.trim().length, `${code} needs a non-empty message`).toBeGreaterThan(
        0,
      );
      for (const jargon of FORBIDDEN_JARGON) {
        expect(
          entry.userMessage.toLowerCase().includes(jargon.toLowerCase()),
          `${code} userMessage must not expose internal jargon "${jargon}"`,
        ).toBe(false);
      }
    }
  });

  it('matches every new CheesesError(<status>, "<code>") literal pair in apps/server/src', () => {
    const mismatches: string[] = [];
    let pairCount = 0;

    for (const file of collectServerSourceFiles(SERVER_SRC_DIR)) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(CHEESES_ERROR_PAIR_RE)) {
        pairCount += 1;
        const status = Number(match[1]);
        const code = match[2] ?? "";
        const registryEntry = ERROR_REGISTRY[code as keyof typeof ERROR_REGISTRY];
        if (!registryEntry) {
          mismatches.push(`${path.relative(SERVER_SRC_DIR, file)}: unknown code "${code}"`);
          continue;
        }
        if (registryEntry.status !== status) {
          mismatches.push(
            `${path.relative(SERVER_SRC_DIR, file)}: ${code} uses status ${status} but registry says ${registryEntry.status}`,
          );
        }
      }
    }

    expect(pairCount, "literal-pair scan must actually find pairs").toBeGreaterThanOrEqual(10);
    expect(mismatches).toEqual([]);
  });

  it("keeps a real thrown core error in sync with the registry (UNSUPPORTED_SPEC_VERSION -> 422)", () => {
    expect(() => validateSpecVersion(SPEC_VERSION, "ontology/ontology.yaml")).not.toThrow();

    let thrown: unknown = null;
    try {
      validateSpecVersion("0.9", "ontology/ontology.yaml");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CheesesError);
    const error = thrown as CheesesError;
    expect(error.code).toBe("UNSUPPORTED_SPEC_VERSION");
    expect(error.status).toBe(ERROR_REGISTRY.UNSUPPORTED_SPEC_VERSION.status);
    expect(error.status).toBe(422);
  });
});
