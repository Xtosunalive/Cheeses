import fs from "node:fs";
import path from "node:path";
import { API_PATHS } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { type AppType, createApp } from "../../src/app.js";

const ROUTES_DIR = path.resolve(import.meta.dirname, "../../src/routes");

/**
 * Routes audit gate (M4 governance, contract 07 §二):
 * 1. Route files MUST reference HTTP paths exclusively via the shared API_PATHS
 *    constants — raw "/api/..." string literals are forbidden (prevents route drift).
 * 2. The same method + path MUST NOT be mounted twice.
 * 3. The expected mounted set (all 0.1 endpoints; DOCUMENTS_REGISTER stays until M5,
 *    ADR-039) MUST be a subset of the actually mounted routes. The two M4 read-only
 *    routes (search / wakeup) are registered in API_PATHS now but stay in a TEMP
 *    pending set until Agent-Server wires them in stage 2.
 */

function collectRouteFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ts$/.test(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

const STRING_LITERAL_RE = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

function findRawApiPathLiterals(source: string): string[] {
  const hits: string[] = [];
  for (const match of source.matchAll(STRING_LITERAL_RE)) {
    const literal = match[2] ?? "";
    if (literal.startsWith("/api") || literal.includes("/api/")) {
      hits.push(literal);
    }
  }
  return hits;
}

interface MountedRoute {
  readonly method: string;
  readonly path: string;
}

function mountAuditedApp(): { app: AppType; routes: MountedRoute[] } {
  const vault = createTempVault();
  const { app, services } = createApp({ libraryRealDir: vault.realDir });
  void services.system.initializeOnBoot();

  const routes = (app.routes as readonly { method: string; path: string }[])
    .filter((route) => route.method !== "ALL")
    .map((route) => ({ method: route.method, path: route.path }));

  return { app, routes };
}

// TEMP-M4: search & wakeup contracts ship in M4 stage A (shared side); Agent-Server
// mounts them in stage 2, and this pending set (together with the constant) must be
// folded into the expected set and deleted when stage 3 closes M4.
const TEMP_M4_PENDING_ROUTES = [API_PATHS.SEARCH, API_PATHS.CONCEPT_WAKEUP] as const;

function expectedMountedPaths(): string[] {
  const pending = new Set<string>(TEMP_M4_PENDING_ROUTES);
  return Object.values(API_PATHS).filter((pathValue) => !pending.has(pathValue));
}

describe("routes audit (API_PATHS single source & duplicate mount guard)", () => {
  it("forbids raw /api string literals in route files (must use API_PATHS constants)", () => {
    const violations: string[] = [];
    for (const file of collectRouteFiles(ROUTES_DIR)) {
      const source = fs.readFileSync(file, "utf8");
      for (const literal of findRawApiPathLiterals(source)) {
        violations.push(`${path.relative(ROUTES_DIR, file)} -> "${literal}"`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("mounts every method+path at most once", () => {
    const { routes } = mountAuditedApp();
    const counts = new Map<string, number>();
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const duplicates = [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([key, count]) => `${key} x${count}`);
    expect(duplicates).toEqual([]);
  });

  it("mounts all expected endpoints (actual ⊇ expected, actual ⊆ registered paths)", () => {
    const { routes } = mountAuditedApp();
    const actualPaths = new Set(routes.map((route) => route.path));

    // Expected ⊆ actual: every 0.1 endpoint path is mounted.
    const missing = expectedMountedPaths().filter((pathValue) => !actualPaths.has(pathValue));
    expect(missing).toEqual([]);

    // Actual ⊆ API_PATHS: no undeclared route sneaks past the registry.
    const registered = new Set<string>(Object.values(API_PATHS));
    const undeclared = [...actualPaths].filter((pathValue) => !registered.has(pathValue));
    expect(undeclared).toEqual([]);
  });

  it("keeps M4 search & wakeup paths declared but still pending until Agent-Server stage 2", () => {
    // TEMP-M4 guard: flips red as a reminder when stage 2 mounts the routes,
    // at which point the pending set must be folded into the expected set above.
    const { routes } = mountAuditedApp();
    const actualPaths = new Set(routes.map((route) => route.path));
    for (const pendingPath of TEMP_M4_PENDING_ROUTES) {
      expect(actualPaths.has(pendingPath)).toBe(false);
    }
  });
});
