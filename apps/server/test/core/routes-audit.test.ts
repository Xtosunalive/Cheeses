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
 * 3. The expected mounted set (all 0.1 endpoints plus the two M4 read-only GET routes
 *    /api/search & /api/concepts/:id/wakeup; DOCUMENTS_REGISTER stays until M5,
 *    ADR-039) MUST be a subset of the actually mounted routes.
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

// M4 stage 3 promotion: search & wakeup are mounted as read-only GET routes,
// so their API_PATHS entries joined the expected mounted set below (sentinel removed).
const EXPECTED_GET_PATHS = [API_PATHS.SEARCH, API_PATHS.CONCEPT_WAKEUP] as const;

function expectedMountedPaths(): string[] {
  return Object.values(API_PATHS);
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

    // Expected ⊆ actual: every endpoint declared in API_PATHS is mounted.
    const missing = expectedMountedPaths().filter((pathValue) => !actualPaths.has(pathValue));
    expect(missing).toEqual([]);

    // Actual ⊆ API_PATHS: no undeclared route sneaks past the registry.
    const registered = new Set<string>(Object.values(API_PATHS));
    const undeclared = [...actualPaths].filter((pathValue) => !registered.has(pathValue));
    expect(undeclared).toEqual([]);
  });

  it("mounts the M4 read-only queries (search & wakeup) with the GET method", () => {
    const { routes } = mountAuditedApp();
    for (const expectedGetPath of EXPECTED_GET_PATHS) {
      const methods = routes
        .filter((route) => route.path === expectedGetPath)
        .map((route) => route.method);
      expect(methods).toContain("GET");
    }
  });
});
