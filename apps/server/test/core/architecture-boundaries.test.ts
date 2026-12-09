import fs from "node:fs";
import path from "node:path";
import { MCP_TOOL_NAME_SET } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SHARED_SRC = path.join(REPO_ROOT, "packages/shared/src");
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
    // 流式写、整文件复制/链接、建临时目录同样是落盘：清单缺 createWriteStream 时曾漏掉备份域
    // 直接写临时归档（现统一经 core/backup-fs 的 withTempUploadArchive 落盘并用完即删）。
    const forbiddenWritePattern =
      /\b(writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|mkdirSync|writeFile|appendFile|rename|unlink|createWriteStream|cpSync|copyFileSync|symlinkSync|linkSync|truncateSync|mkdtempSync)\s*\(/g;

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

  it("Rule 3 (1.0/2.0/3.0): domains/{discovery,ai,mcp,org,assist} NEVER import core/command* (physical zero write authority)", () => {
    // 目录尚不存在时断言自然通过（collectTsFiles 返回空集），写法面向「目录出现即生效」。
    const violations: string[] = [];
    for (const domainDir of ["discovery", "ai", "mcp", "org", "assist"]) {
      for (const file of collectTsFiles(path.join(SERVER_SRC, "domains", domainDir))) {
        const source = fs.readFileSync(file, "utf8");
        for (const imp of extractImports(source)) {
          const target = resolveRelativeTarget(file, imp.specifier);
          if (target && /apps\/server\/src\/core\/command([a-z-]*)?(\.js|\.ts)?$/.test(target)) {
            violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
          }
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

  it("Rule 5c (v2.3 M21): domains/* dependency graph is strictly acyclic", () => {
    const domainsRoot = path.join(SERVER_SRC, "domains");
    const adjacency = new Map<string, Set<string>>();
    for (const file of collectTsFiles(domainsRoot)) {
      const ownerDomain = path.relative(domainsRoot, path.dirname(file)).split(path.sep)[0]!;
      if (!adjacency.has(ownerDomain)) {
        adjacency.set(ownerDomain, new Set());
      }
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (!target?.startsWith("apps/server/src/domains/")) continue;
        const targetDomain = target.slice("apps/server/src/domains/".length).split("/")[0]!;
        if (targetDomain !== ownerDomain) {
          adjacency.get(ownerDomain)!.add(targetDomain);
        }
      }
    }

    const cycles: string[] = [];
    const state = new Map<string, "visiting" | "visited">();
    const stack: string[] = [];
    const dfs = (node: string): void => {
      state.set(node, "visiting");
      stack.push(node);
      for (const next of [...(adjacency.get(node) ?? [])].sort()) {
        const nextState = state.get(next);
        if (nextState === "visiting") {
          const startIdx = stack.indexOf(next);
          cycles.push([...stack.slice(startIdx), next].join(" -> "));
        } else if (!nextState) {
          dfs(next);
        }
      }
      stack.pop();
      state.set(node, "visited");
    };
    for (const domain of [...adjacency.keys()].sort()) {
      if (!state.has(domain)) {
        dfs(domain);
      }
    }
    expect(cycles).toEqual([]);
    // v3.0 M23 单向约束：仅允许 governance -> assist，严禁 assist 反向导入 governance
    expect([...(adjacency.get("assist") ?? [])]).not.toContain("governance");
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
      if (tokenBindingPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含 -[var(--] 双套 Token 绑定`);
      }
    }
    expect(violations).toEqual([]);
  });
});

/**
 * Rule 7 视觉排版守卫（ADR-043 / M5，contract 07 §三.2）：
 * - a) 清零并彻底删除散写字号类 `.t-12 / .t-13 / .t-14 / .t-16 / .t-18`（含 css 选择器与
 *      tsx className；覆盖 Rule 6 已有的 t-13/t-16 并扩展至 t-12/t-14/t-18，Rule 6 保留不动）；
 * - b) 业务组件严禁硬编码 `fontSize:` 与 Tailwind 任意字号 `text-[...px]`，Tailwind 严格
 *      仅写布局与间距，字阶唯一收口 `antd-theme.ts`；
 * - 白名单（相对 apps/web/src 后缀匹配）仅放行 `features/graph/GraphCanvas.tsx`（SVG 文字）
 *      与 `lib/antd-theme.ts`（主题唯一真身）豁免 b)；a) 全查不豁免。
 * 注：M5 交接期 apps/web 仍存量大违规属预期（Agent-Web 正在清零），本规则上线即红、
 * 清零后转绿；本测试只拦 apps/web，禁止为转绿而削弱规则或改动白名单外业务文件。
 */
describe("Architecture Rule 7 visual typography guard (ADR-043 / M5 / ADR-084)", () => {
  /** Whitelisted files (suffix match, posix, relative to apps/web/src) skip the b) checks only. */
  const RULE7_FONT_WHITELIST_SUFFIXES = [
    "features/graph/GraphCanvas.tsx",
    "lib/antd-theme.ts",
  ] as const;

  interface Rule7Violation {
    readonly file: string;
    readonly line: number;
    readonly reason: string;
  }

  function collectWebSourceFiles(): string[] {
    const results: string[] = [];
    const walk = (dir: string): void => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name)) {
          results.push(abs);
        }
      }
    };
    walk(WEB_SRC);
    return results.sort();
  }

  function scanRule7Violations(): Rule7Violation[] {
    const violations: Rule7Violation[] = [];
    const legacyClassPattern = /\bt-1[23468]\b/;
    const hardcodedFontSizePattern = /fontSize\s*:/;
    const tailwindArbitraryFontSizePattern = /text-\[\d+(?:\.\d+)?px\]/;
    // ADR-084：标准 Tailwind 字号类（text-xs/sm/base/lg/xl）一并封口——字阶唯一收口
    // antd-theme token + theme.css 排版/作用域类（.micro / .lead / graph-card-* 家族）。
    const tailwindStandardFontSizePattern = /\btext-(?:xs|sm|base|lg|xl)\b/;
    for (const file of collectWebSourceFiles()) {
      const relToWeb = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const skipFontChecks = RULE7_FONT_WHITELIST_SUFFIXES.some((suffix) =>
        relToWeb.endsWith(suffix),
      );
      const relToRepo = path.relative(REPO_ROOT, file);
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, index) => {
        const lineNo = index + 1;
        if (legacyClassPattern.test(line)) {
          violations.push({
            file: relToRepo,
            line: lineNo,
            reason:
              "含废弃散写字号类 .t-12/.t-13/.t-14/.t-16/.t-18（应迁原生 Typography + 主题字阶）",
          });
        }
        if (skipFontChecks) {
          return;
        }
        if (hardcodedFontSizePattern.test(line)) {
          violations.push({
            file: relToRepo,
            line: lineNo,
            reason: "业务组件硬编码 fontSize:（字阶唯一收口 antd-theme.ts，ADR-043）",
          });
        }
        if (tailwindArbitraryFontSizePattern.test(line)) {
          violations.push({
            file: relToRepo,
            line: lineNo,
            reason: "Tailwind 任意字号 text-[...px]（Tailwind 仅限布局与间距）",
          });
        }
        if (tailwindStandardFontSizePattern.test(line)) {
          violations.push({
            file: relToRepo,
            line: lineNo,
            reason:
              "Tailwind 标准字号类 text-xs/sm/base/lg/xl 回潮（字阶唯一收口 antd-theme token + theme.css 作用域类，ADR-084）",
          });
        }
      });
    }
    return violations;
  }

  it("flags every typography violation as 文件:行号 with zero whitelisted-file escapes for legacy classes", () => {
    const violations = scanRule7Violations();
    // 交接期必然红：apps/web 清零完成前允许非空，但输出必须是精确的「文件:行号」清单，
    // 且白名单文件（GraphCanvas.tsx / antd-theme.ts）绝不允许出现 legacy class 违规。
    for (const violation of violations) {
      expect(violation.file).toMatch(/\.(ts|tsx|css)$/);
      expect(violation.line).toBeGreaterThan(0);
      expect(violation.reason.length).toBeGreaterThan(0);
      const isWhitelisted = RULE7_FONT_WHITELIST_SUFFIXES.some((suffix) =>
        violation.file.endsWith(`apps/web/src/${suffix}`),
      );
      if (isWhitelisted) {
        expect(violation.reason).not.toContain("fontSize:");
        expect(violation.reason).not.toContain("text-[");
      }
    }
  });

  it("keeps the M5 clearance gate red until Agent-Web zeroes all violations", () => {
    // M5 收口断言：清零完成后此断言转绿（违规清单必须为空）。
    // 交接期按 ADR-043 预期红——并行 Agent-Web 正在清零 .t-1x / fontSize: / text-[..px]。
    const violations = scanRule7Violations();
    const rendered = violations.map((v) => `${v.file}:${v.line} ${v.reason}`);
    expect(rendered).toEqual([]);
  });
});

/**
 * Rule 8 MCP 白名单与鉴权防漏框架（1.0 新增，ADR-050 / ADR-053，contract 07 §2.3）：
 * - 8a：`domains/mcp` 静态扫描到的每一个工具名必须严格 ⊆ 7 只读工具白名单常量，
 *   且 0 写工具、0 旧稿 `ask_question` 残留；
 * - 框架形态：`domains/mcp` 目录尚不存在（M10 前）时断言自然通过，写法面向
 *   「目录出现即生效」；`POST /mcp` 中间件与写路由巡检框架见 routes-audit.test.ts。
 */
describe("Architecture Rule 8 MCP readonly whitelist guard framework (ADR-050/053)", () => {
  it("8a: every statically registered MCP tool name stays within the 7-tool readonly whitelist", () => {
    const violations: string[] = [];
    const registeredToolNames = new Set<string>();
    for (const file of collectTsFiles(path.join(SERVER_SRC, "domains/mcp"))) {
      const source = fs.readFileSync(file, "utf8");
      if (/\bask_question\b/.test(source)) {
        violations.push(
          `${path.relative(REPO_ROOT, file)} references removed legacy tool "ask_question"`,
        );
      }
      // tool-registry 惯用法：`name: "x"` / `name = "x"` / `registerTool("x"`（静态扫描框架）
      for (const match of source.matchAll(/\bname\s*[:=]\s*["']([A-Za-z0-9_]+)["']/g)) {
        registeredToolNames.add(match[1]!);
      }
      for (const match of source.matchAll(/\bregisterTool\s*\(\s*["']([A-Za-z0-9_]+)["']/g)) {
        registeredToolNames.add(match[1]!);
      }
    }
    for (const name of registeredToolNames) {
      if (!MCP_TOOL_NAME_SET.has(name)) {
        violations.push(`MCP tool "${name}" is outside the 7-tool readonly whitelist`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("8a: the shared whitelist constant is exactly the 7 readonly tools (0 write tools)", () => {
    expect([...MCP_TOOL_NAME_SET].sort()).toEqual(
      [
        "check_readiness",
        "check_answerable",
        "search_concepts",
        "get_concept",
        "get_concept_relations",
        "get_concept_evidence",
        "get_source_excerpt",
      ].sort(),
    );
  });
});

/**
 * v1.3 统一策略底座守卫（ADR-073，v1.3.md §3.1 L1 守卫 / AC-R13-03）：
 * - `core/policy.ts` 与 `core/policy-migration.ts` 零反向导 `domains/*`（Rule 1 强化点检）
 *   且零 I/O 零写盘（不 import fs / better-sqlite3 / write-file-atomic，不调用任何
 *   `*Sync` / `writeFile` 形态的磁盘原语）——四元组纯函数是两张派生门禁列的唯一投影来源；
 * - `domains/ontology/service.ts` 单文件 ≤ 400 行（v1.2.3 红队观察项收口守卫，
 *   AGENTS §3 物理目录模块化红线）。
 */
describe("Architecture v1.3 policy foundation guards (ADR-073 / AC-R13-03)", () => {
  const POLICY_PURE_FILES = [
    path.join(SERVER_SRC, "core/policy.ts"),
    path.join(SERVER_SRC, "core/policy-migration.ts"),
  ];
  const FORBIDDEN_POLICY_IMPORTS = new Set([
    "fs",
    "node:fs",
    "node:fs/promises",
    "path",
    "node:path",
    "better-sqlite3",
    "write-file-atomic",
  ]);
  const DISK_PRIMITIVE_PATTERN =
    /\b(readFileSync|writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|mkdirSync|readdirSync|statSync|writeFile|appendFile|rename|unlink|openSync|existsSync)\s*\(/g;

  it("core/policy* never imports domains/* and stays pure zero-I/O (no fs/sqlite/atomic-write)", () => {
    const violations: string[] = [];
    for (const file of POLICY_PURE_FILES) {
      expect(fs.existsSync(file), `${file} must exist (v1.3 policy foundation)`).toBe(true);
      const source = fs.readFileSync(file, "utf8");
      for (const imp of extractImports(source)) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (target?.startsWith("apps/server/src/domains/")) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier} (反向导 domains)`);
        }
        if (FORBIDDEN_POLICY_IMPORTS.has(imp.specifier)) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier} (零 I/O 红线)`);
        }
      }
      const diskCalls = source.match(DISK_PRIMITIVE_PATTERN);
      if (diskCalls && diskCalls.length > 0) {
        violations.push(`${path.relative(REPO_ROOT, file)} 调用磁盘原语 ${diskCalls.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces global single-file line limits across shared, server and web (<=400 lines, thin routes <=200 lines; tests exempt)", () => {
    const violations: string[] = [];
    for (const file of [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ]) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const isThinRoute =
        rel.startsWith("apps/server/src/routes/") &&
        !rel.startsWith("apps/server/src/routes/middleware/") &&
        path.basename(file) !== "helpers.ts";
      const limit = isThinRoute ? 200 : 400;
      const lineCount = fs
        .readFileSync(file, "utf8")
        .replace(/\r?\n$/, "")
        .split(/\r?\n/).length;
      if (lineCount > limit) {
        violations.push(`${rel}: ${lineCount} lines > ${limit}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
