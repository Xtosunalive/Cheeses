import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SERVER_SRC = path.join(REPO_ROOT, "apps/server/src");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(abs));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(abs);
    }
  }
  return results.sort();
}

interface ParsedImport {
  readonly specifier: string;
  readonly isTypeOnly: boolean;
}

function extractImports(source: string): ParsedImport[] {
  const imports: ParsedImport[] = [];
  const staticImportRe =
    /^\s*(?:import|export)\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm;
  let match = staticImportRe.exec(source);
  while (match !== null) {
    imports.push({
      isTypeOnly: Boolean(match[1]),
      specifier: match[2]!,
    });
    match = staticImportRe.exec(source);
  }
  const dynamicImportRe = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
  match = dynamicImportRe.exec(source);
  while (match !== null) {
    imports.push({
      isTypeOnly: false,
      specifier: match[1]!,
    });
    match = dynamicImportRe.exec(source);
  }
  return imports;
}

function resolveRelativeTarget(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  return path.relative(REPO_ROOT, resolved).split(path.sep).join("/");
}

describe("Architecture 4 unidirectional dependency boundaries (docs/04 §四)", () => {
  it("Rule 1: apps/server/src/core/* NEVER imports from domains/*", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(path.join(SERVER_SRC, "core"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (target?.startsWith("apps/server/src/domains/")) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 2: apps/server/src/domains/* NEVER bypasses core/command to write/delete on disk", () => {
    const violations: string[] = [];
    const forbiddenWritePattern =
      /\b(writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|mkdirSync|writeFile|appendFile|rename|unlink)\s*\(/g;

    for (const file of collectTsFiles(path.join(SERVER_SRC, "domains"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        if (imp.specifier === "write-file-atomic") {
          violations.push(`${path.relative(REPO_ROOT, file)} imports write-file-atomic`);
        }
      }
      const matches = source.match(forbiddenWritePattern);
      if (matches && matches.length > 0) {
        violations.push(`${path.relative(REPO_ROOT, file)} calls ${matches.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 3: apps/server/src/domains/discovery/* NEVER imports core/command (zero write authority)", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(path.join(SERVER_SRC, "domains/discovery"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (target && /apps\/server\/src\/core\/command(\.js|\.ts)?$/.test(target)) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 4: apps/web/src/* NEVER imports non-type runtime code from apps/server", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(WEB_SRC)) {
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        if (imp.isTypeOnly) continue;
        const target = resolveRelativeTarget(file, imp.specifier);
        if (imp.specifier.startsWith("@cheeses/server") || target?.startsWith("apps/server/")) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("Architecture 0.2 physical modularization red lines (AGENTS §3.4/§3.5/§3.6)", () => {
  it("Rule 5a: domains/<A> NEVER deep-imports private files of domains/<B> (only via index.ts facade)", () => {
    const violations: string[] = [];
    const domainsRoot = path.join(SERVER_SRC, "domains");
    for (const file of collectTsFiles(domainsRoot)) {
      const ownerDomain = path.relative(domainsRoot, path.dirname(file)).split(path.sep)[0]!;
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (!target?.startsWith("apps/server/src/domains/")) continue;
        const parts = target.slice("apps/server/src/domains/".length).split("/");
        const targetDomain = parts[0]!;
        const lastPart = (parts[parts.length - 1] ?? "").replace(/\.(js|ts|tsx)$/, "");
        const isFacade = parts.length === 1 || (parts.length === 2 && lastPart === "index");
        if (targetDomain !== ownerDomain && !isFacade) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 5b: routes/* NEVER imports fs/better-sqlite3/simple-git directly", () => {
    const violations: string[] = [];
    const forbidden = new Set(["fs", "node:fs", "better-sqlite3", "simple-git"]);
    for (const file of collectTsFiles(path.join(SERVER_SRC, "routes"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        if (forbidden.has(imp.specifier)) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 5b: features/<A> NEVER deep-imports private files of features/<B> (only via index.ts facade)", () => {
    const violations: string[] = [];
    const featuresRoot = path.join(WEB_SRC, "features");
    for (const file of collectTsFiles(featuresRoot)) {
      const ownerFeature = path.relative(featuresRoot, path.dirname(file)).split(path.sep)[0]!;
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        let target: string | null = null;
        const aliasMatch = imp.specifier.match(/^@\/features\/(.+)$/);
        if (aliasMatch) {
          target = `apps/web/src/features/${aliasMatch[1]}`;
        } else if (imp.specifier.startsWith(".")) {
          target = resolveRelativeTarget(file, imp.specifier);
        }
        if (!target?.startsWith("apps/web/src/features/")) continue;
        const parts = target.slice("apps/web/src/features/".length).split("/");
        const targetFeature = parts[0]!;
        const lastPart = (parts[parts.length - 1] ?? "").replace(/\.(js|ts|tsx)$/, "");
        const isFacade = parts.length === 1 || (parts.length === 2 && lastPart === "index");
        if (targetFeature !== ownerFeature && !isFacade) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("Rule 6: apps/web/src NEVER contains .t-13/.t-16 legacy classes or -[var(-- token bindings", () => {
    const violations: string[] = [];
    const legacyClassPattern = /\bt-1[36]\b/;
    const tokenBindingPattern =
      /(?:bg|text|border|ring|from|to|fill|stroke|decoration|outline|shadow)-\[var\(--/;
    for (const file of collectTsFiles(WEB_SRC)) {
      const source = fs.readFileSync(file, "utf8");
      if (legacyClassPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含废弃字号类 .t-13/.t-16`);
      }
      if (tokenBindingPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含 -[var(--] 双套 Token 绑定`);
      }
    }
    const cssDir = path.join(WEB_SRC, "styles");
    for (const file of fs.existsSync(cssDir) ? collectTsFiles(cssDir) : []) {
      // styles 目录下仅 .css 会被上面漏掉，这里补扫 css 文件
    }
    const cssFiles: string[] = [];
    const walkCss = (dir: string): void => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walkCss(abs);
        else if (entry.isFile() && /\.(css)$/.test(entry.name)) cssFiles.push(abs);
      }
    };
    walkCss(WEB_SRC);
    for (const file of cssFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (legacyClassPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含废弃字号类 .t-13/.t-16`);
      }
    }
    expect(violations).toEqual([]);
  });
});
