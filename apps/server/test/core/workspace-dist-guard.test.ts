import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const WORKSPACE_GROUPS = ["packages", "apps"];

interface PackageJson {
  readonly name?: string;
  readonly main?: string;
  readonly exports?: unknown;
  readonly scripts?: Record<string, string>;
}

interface DistBackedPackage {
  readonly dir: string;
  readonly name: string;
  readonly entry: string;
  readonly developmentEntry?: string;
}

function readPackage(file: string): PackageJson {
  return JSON.parse(fs.readFileSync(file, "utf8")) as PackageJson;
}

/** 递归收集对象里指定键下的全部字符串值（`exports` 的条件分支可任意嵌套）。 */
function collectStringValues(value: unknown, key: string, out: string[] = []): string[] {
  if (typeof value === "object" && value !== null) {
    for (const [childKey, childValue] of Object.entries(value)) {
      if (childKey === key && typeof childValue === "string") {
        out.push(childValue);
      } else {
        collectStringValues(childValue, key, out);
      }
    }
  }
  return out;
}

/**
 * 默认入口（`main` / `exports` 的 `default` 条件）指向 `dist/` 构建产物的 workspace 包：
 * 以源码态（`tsx`）拉起的子进程在产物缺失时直接 `ERR_MODULE_NOT_FOUND`。
 */
function listDistBackedPackages(): DistBackedPackage[] {
  const out: DistBackedPackage[] = [];
  for (const group of WORKSPACE_GROUPS) {
    const groupDir = path.join(REPO_ROOT, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      const manifest = path.join(groupDir, entry.name, "package.json");
      if (!entry.isDirectory() || !fs.existsSync(manifest)) continue;
      const pkg = readPackage(manifest);
      const distEntry = [pkg.main ?? "", ...collectStringValues(pkg.exports, "default")].find(
        (target) => target.startsWith("./dist/"),
      );
      if (!distEntry || !pkg.name) continue;
      out.push({
        dir: path.dirname(manifest),
        name: pkg.name,
        entry: distEntry,
        developmentEntry: collectStringValues(pkg.exports, "development")[0],
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 脚本文本里经由 `--filter <包名>`（含其调用的 `pnpm run <脚本>`，至多两层）实际构建的包。 */
function builtPackages(
  script: string | undefined,
  scripts: Record<string, string>,
  depth = 0,
): Set<string> {
  const names = new Set<string>();
  for (const match of (script ?? "").matchAll(/--filter\s+["']?([@\w/.-]+)/g)) {
    names.add(match[1] ?? "");
  }
  if (depth < 2) {
    for (const match of (script ?? "").matchAll(/pnpm run\s+([\w:@-]+)/g)) {
      for (const name of builtPackages(scripts[match[1] ?? ""], scripts, depth + 1)) {
        names.add(name);
      }
    }
  }
  return names;
}

/**
 * workspace 产物导出守卫：`@cheeses/shared` 的默认导出指向 `dist/`（供 `node dist/index.js`
 * 产物运行态消费），因此全新检出必须「安装即构建」，且测试 / E2E 起跑前重建（测试拉起的
 * 源码态子进程不得跑陈旧产物）；`pnpm dev` 则经 `development` 条件直接吃源码。
 */
describe("workspace dist export guard (clean-checkout resolution)", () => {
  const rootScripts = readPackage(path.join(REPO_ROOT, "package.json")).scripts ?? {};
  const distBacked = listDistBackedPackages();
  const unreached = (script: string | undefined): string[] => {
    const built = builtPackages(script, rootScripts);
    return distBacked.filter((pkg) => !built.has(pkg.name)).map((pkg) => pkg.name);
  };

  it("finds the shared package among dist-backed workspace packages (guard stays meaningful)", () => {
    expect(distBacked.map((pkg) => pkg.name)).toContain("@cheeses/shared");
  });

  it("builds every dist-backed package on postinstall (tests, E2E and ad-hoc tsx resolve before any build)", () => {
    expect(unreached(rootScripts.postinstall)).toEqual([]);
  });

  it("rebuilds every dist-backed package right before test and test:e2e (spawned children never run a stale build)", () => {
    for (const scriptName of ["test", "test:e2e"]) {
      expect(unreached(rootScripts[scriptName]), scriptName).toEqual([]);
    }
  });

  it("keeps the default entry of every dist-backed package on disk when tests run (run pnpm install if missing)", () => {
    const missing = distBacked
      .filter((pkg) => !fs.existsSync(path.join(pkg.dir, pkg.entry)))
      .map((pkg) => `${pkg.name} -> ${pkg.entry}`);
    expect(missing).toEqual([]);
  });

  it("keeps pnpm dev on live source through the development export condition (no dist, no stale build)", () => {
    const serverDev = readPackage(path.join(REPO_ROOT, "apps/server/package.json")).scripts?.dev;
    expect(serverDev ?? "").toContain("--conditions=development");
    const withoutSourceEntry = distBacked
      .filter((pkg) => !pkg.developmentEntry?.startsWith("./src/"))
      .map((pkg) => pkg.name);
    expect(withoutSourceEntry).toEqual([]);
  });

  /**
   * v3.2 #65-E：test:watch / 单文件 vitest run 不经 build:shared，凡是测试期拉起的
   * tsx 子进程（E2E 夹具起服、stdio 冒烟、boot fail-closed）必须统一带
   * `--conditions=development` 直消费 @cheeses/shared 源码，绝不跑陈旧 dist。
   */
  it("wires --conditions=development into every test-spawned tsx child process", () => {
    const spawnSites: ReadonlyArray<{ readonly file: string; readonly minHits: number }> = [
      { file: "tests/e2e/fixtures.ts", minHits: 2 },
      { file: "tests/e2e/mcp-protocols.test.ts", minHits: 1 },
      { file: "apps/server/test/core/version-boot.test.ts", minHits: 1 },
      { file: "apps/server/test/domains/mcp/stdio-entry.test.ts", minHits: 1 },
    ];
    for (const { file, minHits } of spawnSites) {
      const abs = path.join(REPO_ROOT, file);
      const source = fs.readFileSync(abs, "utf8");
      const hits = source.match(/--conditions=development/g)?.length ?? 0;
      expect(
        hits,
        `${file} must spawn tsx children with --conditions=development`,
      ).toBeGreaterThanOrEqual(minHits);
    }
  });
});
