import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MCP_TOOL_NAME_SET } from "@cheeses/shared";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  POLICY_DISK_PRIMITIVES,
  RULE2_WRITE_PRIMITIVES,
  collectTsFiles,
  loadGuardFacts,
  parseGuardFacts,
} from "./guard-ast.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SHARED_SRC = path.join(REPO_ROOT, "packages/shared/src");
const SERVER_SRC = path.join(REPO_ROOT, "apps/server/src");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

/** 相对 import 目标解析（baseRoot 参数化：真实仓库根 / os.tmpdir() 夹具根共用判定口径）。 */
function makeTargetResolver(
  baseRoot: string,
): (fromFile: string, specifier: string) => string | null {
  return (fromFile: string, specifier: string): string | null => {
    if (!specifier.startsWith(".")) return null;
    const resolved = path.resolve(path.dirname(fromFile), specifier);
    return path.relative(baseRoot, resolved).split(path.sep).join("/");
  };
}

const resolveRelativeTarget = makeTargetResolver(REPO_ROOT);

// ---------------------------------------------------------------------------
// Rule 扫描原语（目录参数化：真实源码树与 os.tmpdir() 注入夹具共用同一判定路径）
// ---------------------------------------------------------------------------

/** Rule 1: core/* 永不 import domains/*。 */
function scanRule1Core(
  coreDir: string,
  resolveRelative: (fromFile: string, specifier: string) => string | null = resolveRelativeTarget,
): string[] {
  const violations: string[] = [];
  for (const file of collectTsFiles(coreDir)) {
    for (const imp of loadGuardFacts(file).imports) {
      const target = resolveRelative(file, imp.specifier);
      if (target?.startsWith("apps/server/src/domains/")) {
        violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
      }
    }
  }
  return violations;
}

/** Rule 2: domains/* 永不绕过 core/command 直接落盘（含 write-file-atomic 直引）。 */
function scanRule2Domains(domainsDir: string): string[] {
  const violations: string[] = [];
  // 流式写、整文件复制/链接、建临时目录同样是落盘：清单缺 createWriteStream 时曾漏掉备份域
  // 直接写临时归档（现统一经 core/backup-fs 的 withTempUploadArchive 落盘并用完即删）。
  for (const file of collectTsFiles(domainsDir)) {
    const facts = loadGuardFacts(file);
    for (const imp of facts.imports) {
      if (imp.specifier === "write-file-atomic") {
        violations.push(`${path.relative(REPO_ROOT, file)} imports write-file-atomic`);
      }
    }
    const hits = facts.diskCallHits
      .filter((hit) => RULE2_WRITE_PRIMITIVES.has(hit.name))
      .map((hit) => hit.detail);
    if (hits.length > 0) {
      violations.push(`${path.relative(REPO_ROOT, file)} calls ${hits.join(", ")}`);
    }
  }
  return violations;
}

/** Rule 3: 指定域目录永不 import core/command*（物理零写权限）。 */
function scanRule3NoCommandImport(
  serverSrc: string,
  domainDirs: readonly string[],
  resolveRelative: (fromFile: string, specifier: string) => string | null = resolveRelativeTarget,
): string[] {
  const violations: string[] = [];
  for (const domainDir of domainDirs) {
    for (const file of collectTsFiles(path.join(serverSrc, "domains", domainDir))) {
      for (const imp of loadGuardFacts(file).imports) {
        const target = resolveRelative(file, imp.specifier);
        if (target && /apps\/server\/src\/core\/command([a-z-]*)?(\.js|\.ts)?$/.test(target)) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
        }
      }
    }
  }
  return violations;
}

/** Rule 4: web 永不 import server 运行时代码（type-only 豁免）。 */
function scanRule4Web(webSrc: string): string[] {
  const violations: string[] = [];
  for (const file of collectTsFiles(webSrc)) {
    for (const imp of loadGuardFacts(file).imports) {
      if (imp.isTypeOnly) continue;
      const target = resolveRelativeTarget(file, imp.specifier);
      if (imp.specifier.startsWith("@cheeses/server") || target?.startsWith("apps/server/")) {
        violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
      }
    }
  }
  return violations;
}

/** Rule 5a: domains/<A> 永不深导 domains/<B> 私有文件（仅 index 门面）。 */
function scanRule5aDomains(
  domainsRoot: string,
  resolveRelative: (fromFile: string, specifier: string) => string | null = resolveRelativeTarget,
): string[] {
  const violations: string[] = [];
  for (const file of collectTsFiles(domainsRoot)) {
    const ownerDomain = path.relative(domainsRoot, path.dirname(file)).split(path.sep)[0]!;
    for (const imp of loadGuardFacts(file).imports) {
      const target = resolveRelative(file, imp.specifier);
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
  return violations;
}

/** Rule 5b: routes/* 永不直引 fs / fs-promises / better-sqlite3 / simple-git。 */
const RULE5B_FORBIDDEN_ROUTE_SPECS = new Set([
  "fs",
  "node:fs",
  "fs/promises",
  "node:fs/promises",
  "better-sqlite3",
  "simple-git",
]);

function scanRule5bRoutes(routesDir: string, forbidden: ReadonlySet<string>): string[] {
  const violations: string[] = [];
  for (const file of collectTsFiles(routesDir)) {
    for (const imp of loadGuardFacts(file).imports) {
      if (forbidden.has(imp.specifier)) {
        violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier}`);
      }
    }
  }
  return violations;
}

/** Rule 5b: features/<A> 永不深导 features/<B> 私有文件（仅 index 门面）。 */
function scanRule5bFeatures(featuresRoot: string): string[] {
  const violations: string[] = [];
  for (const file of collectTsFiles(featuresRoot)) {
    const ownerFeature = path.relative(featuresRoot, path.dirname(file)).split(path.sep)[0]!;
    for (const imp of loadGuardFacts(file).imports) {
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
  return violations;
}

/** Rule 5c: 构建 domains 依赖邻接表（AST import 事实，跨行 import 语句同样正确解析）。 */
function collectDomainDependencyGraph(
  domainsRoot: string,
  resolveRelative: (fromFile: string, specifier: string) => string | null = resolveRelativeTarget,
): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const file of collectTsFiles(domainsRoot)) {
    const ownerDomain = path.relative(domainsRoot, path.dirname(file)).split(path.sep)[0]!;
    if (!adjacency.has(ownerDomain)) {
      adjacency.set(ownerDomain, new Set());
    }
    for (const imp of loadGuardFacts(file).imports) {
      const target = resolveRelative(file, imp.specifier);
      if (!target?.startsWith("apps/server/src/domains/")) continue;
      const targetDomain = target.slice("apps/server/src/domains/".length).split("/")[0]!;
      if (targetDomain !== ownerDomain) {
        adjacency.get(ownerDomain)!.add(targetDomain);
      }
    }
  }
  return adjacency;
}

function detectDomainCycles(adjacency: Map<string, Set<string>>): string[] {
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
  return cycles;
}

describe("Architecture 4 unidirectional dependency boundaries (docs/04 §四)", () => {
  it("Rule 1: apps/server/src/core/* NEVER imports from domains/*", () => {
    expect(scanRule1Core(path.join(SERVER_SRC, "core"))).toEqual([]);
  });

  it("Rule 2: apps/server/src/domains/* NEVER bypasses core/command to write/delete on disk", () => {
    expect(scanRule2Domains(path.join(SERVER_SRC, "domains"))).toEqual([]);
  });

  it("Rule 3 (1.0/2.0/3.0/3.6): domains/{discovery,ai,mcp,org,assist,passages} NEVER import core/command* (physical zero write authority)", () => {
    // 目录尚不存在时断言自然通过（collectTsFiles 返回空集），写法面向「目录出现即生效」。
    expect(
      scanRule3NoCommandImport(SERVER_SRC, ["discovery", "ai", "mcp", "org", "assist", "passages"]),
    ).toEqual([]);
  });

  it("Rule 4: apps/web/src/* NEVER imports non-type runtime code from apps/server", () => {
    expect(scanRule4Web(WEB_SRC)).toEqual([]);
  });
});

describe("Architecture 0.2 physical modularization red lines (AGENTS §3.4/§3.5/§3.6)", () => {
  it("Rule 5a: domains/<A> NEVER deep-imports private files of domains/<B> (only via index.ts facade)", () => {
    expect(scanRule5aDomains(path.join(SERVER_SRC, "domains"))).toEqual([]);
  });

  it("Rule 5c (v2.3 M21): domains/* dependency graph is strictly acyclic", () => {
    const adjacency = collectDomainDependencyGraph(path.join(SERVER_SRC, "domains"));
    expect(detectDomainCycles(adjacency)).toEqual([]);
    // v3.0 M23 单向约束：仅允许 governance -> assist，严禁 assist 反向导入 governance
    expect([...(adjacency.get("assist") ?? [])]).not.toContain("governance");
    // v3.6 M35：passages 严禁反向导入 mcp / governance
    expect([...(adjacency.get("passages") ?? [])]).not.toContain("mcp");
    expect([...(adjacency.get("passages") ?? [])]).not.toContain("governance");
  });

  it("Rule 5b: routes/* NEVER imports fs/fs-promises/better-sqlite3/simple-git directly", () => {
    expect(scanRule5bRoutes(path.join(SERVER_SRC, "routes"), RULE5B_FORBIDDEN_ROUTE_SPECS)).toEqual(
      [],
    );
  });

  it("Rule 5b: features/<A> NEVER deep-imports private files of features/<B> (only via index.ts facade)", () => {
    expect(scanRule5bFeatures(path.join(WEB_SRC, "features"))).toEqual([]);
  });

  it("Rule 6: apps/web/src NEVER contains .t-13/.t-16 legacy classes or -[var(-- token bindings", () => {
    const violations: string[] = [];
    const legacyClassPattern = /\bt-1[36]\b/;
    const tokenBindingPattern =
      /(?:bg|text|border|ring|from|to|fill|stroke|decoration|outline|shadow)-\[var\(--/;
    const checkSource = (file: string, source: string): void => {
      if (legacyClassPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含废弃字号类 .t-13/.t-16`);
      }
      if (tokenBindingPattern.test(source)) {
        violations.push(`${path.relative(REPO_ROOT, file)} 含 -[var(--] 双套 Token 绑定`);
      }
    };
    for (const file of collectTsFiles(WEB_SRC)) {
      checkSource(file, fs.readFileSync(file, "utf8"));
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
      checkSource(file, fs.readFileSync(file, "utf8"));
    }
    expect(violations).toEqual([]);
  });

  it("freezes files over 380 lines (shrink-only; remove entries once split)", () => {
    const FROZEN_FILES_OVER_380 = new Set([
      "packages/shared/src/entities.ts",
      "apps/server/src/core/block-patcher.ts",
      "apps/server/src/core/command-assist.ts",
      "apps/server/src/core/command-concepts.ts",
      "apps/server/src/core/command-proposals.ts",
      "apps/server/src/core/command.ts",
      "apps/server/src/core/local-security.ts",
      "apps/server/src/core/validator.ts",
      "apps/server/src/domains/ai/discovery-job-runner.ts",
      "apps/server/src/domains/ai/discovery-pipeline.ts",
      "apps/server/src/domains/assist/relation-suggester.ts",
      "apps/server/src/domains/governance/change-proposal-service.ts",
      "apps/server/src/domains/governance/proposal-execution.ts",
      "apps/server/src/domains/ontology/service.ts",
      "apps/web/src/features/glossary/CertifiedConceptDetail.tsx",
      "apps/web/src/features/glossary/CertifiedDetailSections.tsx",
      "apps/web/src/features/glossary/ConceptFormFields.tsx",
      "apps/web/src/features/glossary/ConceptTableView.tsx",
      "apps/web/src/features/glossary/ConceptsOverview.tsx",
      "apps/web/src/features/glossary/DedupeCandidatesDrawer.tsx",
      "apps/web/src/features/glossary/RelationSuggestionsDrawer.tsx",
      "apps/web/src/features/sources/SelectionToolbar.tsx",
      "apps/web/src/features/sources/frontmatter-preview.ts",
      "apps/web/src/lib/api-client.ts",
    ]);

    const actualOver380 = new Map<string, number>();
    for (const file of [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ]) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const lineCount = fs
        .readFileSync(file, "utf8")
        .replace(/\r?\n$/, "")
        .split(/\r?\n/).length;
      if (lineCount > 380) {
        actualOver380.set(rel, lineCount);
      }
    }

    const violations: string[] = [];
    for (const [rel, lineCount] of actualOver380) {
      if (!FROZEN_FILES_OVER_380.has(rel)) {
        violations.push(`新增超过 380 行文件（禁止新增）: ${rel} (${lineCount} lines)`);
      }
    }
    for (const rel of FROZEN_FILES_OVER_380) {
      if (!actualOver380.has(rel)) {
        violations.push(`文件已 ≤ 380 行或已移除，请从 FROZEN_FILES_OVER_380 同步移除: ${rel}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces <= 200 lines per function/component with a shrink-only frozen baseline", () => {
    const FROZEN_FUNCTIONS_OVER_200 = new Set([
      "apps/server/src/domains/ai/discovery-pipeline.ts#runDiscovery",
      "apps/server/src/domains/discovery/remark-wikilink-discoverer.ts#discover",
      "apps/server/src/domains/documents/document-mentions.ts#buildDocumentMentionsProjection",
      "apps/server/src/domains/documents/scan.ts#scanLibraryCore",
      "apps/server/src/domains/documents/scan.ts#(anonymous)",
      "apps/web/src/AppWorkspace.tsx#AppWorkspace",
      "apps/web/src/components/shell/ActiveExpansionCard.tsx#ActiveExpansionCard",
      "apps/web/src/components/shell/AuthGate.tsx#AuthGate",
      "apps/web/src/components/shell/ManageLibrariesModal.tsx#ManageLibrariesModal",
      "apps/web/src/components/shell/ZoneDocTreePicker.tsx#ZoneDocTreePicker",
      "apps/web/src/features/glossary/AliasGlossaryDrawer.tsx#AliasGlossaryDrawer",
      "apps/web/src/features/glossary/CertifiedConceptDetail.tsx#CertifiedConceptDetail",
      "apps/web/src/features/glossary/CertifiedDetailMainSections.tsx#CertifiedDetailMainSections",
      "apps/web/src/features/glossary/ConceptDetailEditForm.tsx#ConceptDetailEditForm",
      "apps/web/src/features/glossary/ConceptTableView.tsx#ConceptTableView",
      "apps/web/src/features/glossary/ConceptTypesDrawer.tsx#ConceptTypesDrawer",
      "apps/web/src/features/glossary/ConceptsOverview.tsx#ConceptsOverview",
      "apps/web/src/features/glossary/CreateConceptDialog.tsx#CreateConceptDialog",
      "apps/web/src/features/glossary/DedupeCandidatesDrawer.tsx#DedupeCandidatesDrawer",
      "apps/web/src/features/glossary/GlossaryWorkspace.tsx#GlossaryWorkspace",
      "apps/web/src/features/glossary/PendingConceptDetail.tsx#PendingConceptDetail",
      "apps/web/src/features/glossary/PendingGroupSection.tsx#PendingGroupSection",
      "apps/web/src/features/glossary/PendingRelationsSection.tsx#PendingRelationsSection",
      "apps/web/src/features/glossary/RelationSuggestionsDrawer.tsx#RelationSuggestionsDrawer",
      "apps/web/src/features/glossary/SynonymClusterGroups.tsx#SynonymClusterGroups",
      "apps/web/src/features/glossary/WikiDraftSection.tsx#WikiDraftSection",
      "apps/web/src/features/glossary/ZoneDetailPage.tsx#ZoneDetailPage",
      "apps/web/src/features/glossary/ZoneFormCards.tsx#ZoneFormCards",
      "apps/web/src/features/governance/ProposalReviewDrawer.tsx#ProposalReviewDrawer",
      "apps/web/src/features/graph/GraphCanvas.tsx#GraphCanvas",
      "apps/web/src/features/graph/GraphView.tsx#GraphView",
      "apps/web/src/features/graph/graph-layout.ts#computeFullGraphLayout",
      "apps/web/src/features/search/GlobalSearchModal.tsx#GlobalSearchModal",
      "apps/web/src/features/search/SearchPassageCard.tsx#SearchPassageCard",
      "apps/web/src/features/search/SearchPassagePreviewPanel.tsx#SearchPassagePreviewPanel",
      "apps/web/src/features/settings/AiModelRow.tsx#AiModelRow",
      "apps/web/src/features/settings/BackupRestorePanel.tsx#BackupRestorePanel",
      "apps/web/src/features/settings/LogsPanel.tsx#LogsPanel",
      "apps/web/src/features/settings/McpTokensCard.tsx#McpTokensCard",
      "apps/web/src/features/settings/OrgDirectoryPanel.tsx#OrgDirectoryPanel",
      "apps/web/src/features/sources/ConceptHoverCard.tsx#ConceptHoverCard",
      "apps/web/src/features/sources/DocumentConceptReadingCard.tsx#DocumentConceptReadingCard",
      "apps/web/src/features/sources/DocumentDetailHeaderBar.tsx#DocumentDetailHeaderBar",
      "apps/web/src/features/sources/DocumentMentionedConceptsPanel.tsx#DocumentMentionedConceptsPanel",
      "apps/web/src/features/sources/DocumentTreeRows.tsx#DocumentTreeRows",
      "apps/web/src/features/sources/DocumentsInboxOverview.tsx#DocumentsInboxOverview",
      "apps/web/src/features/sources/ExcludedDirsCollapse.tsx#ExcludedDirsCollapse",
      "apps/web/src/features/sources/QuickCreateConceptForm.tsx#QuickCreateConceptForm",
      "apps/web/src/features/sources/SelectionToolbar.tsx#SelectionToolbar",
    ]);

    const actualOver200 = new Map<string, number>();
    for (const file of [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ]) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const text = fs.readFileSync(file, "utf8");
      const sf = ts.createSourceFile(
        rel,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node) => {
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isFunctionExpression(node) ||
            ts.isArrowFunction(node) ||
            ts.isMethodDeclaration(node)) &&
          node.body
        ) {
          const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          const span = end - start + 1;
          if (span > 200) {
            let name = "(anonymous)";
            if (node.name && ts.isIdentifier(node.name)) name = node.name.text;
            else if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
              name = node.parent.name.text;
            } else if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) {
              name = node.parent.name.text;
            }
            actualOver200.set(`${rel}#${name}`, span);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    const violations: string[] = [];
    for (const [key, span] of actualOver200) {
      if (!FROZEN_FUNCTIONS_OVER_200.has(key)) {
        violations.push(`新增超过 200 行函数（禁止新增）: ${key} (${span} lines)`);
      }
    }
    for (const key of FROZEN_FUNCTIONS_OVER_200) {
      if (!actualOver200.has(key)) {
        violations.push(`函数已 ≤ 200 行或已移除，请从 FROZEN_FUNCTIONS_OVER_200 同步移除: ${key}`);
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
      // tool-registry 惯用法（AST 提取）：`name: "x"` / `name = "x"` / `registerTool("x"`
      for (const name of loadGuardFacts(file).toolNameLiterals) {
        registeredToolNames.add(name);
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

  it("core/policy* never imports domains/* and stays pure zero-I/O (no fs/sqlite/atomic-write)", () => {
    const violations: string[] = [];
    for (const file of POLICY_PURE_FILES) {
      expect(fs.existsSync(file), `${file} must exist (v1.3 policy foundation)`).toBe(true);
      const facts = loadGuardFacts(file);
      for (const imp of facts.imports) {
        const target = resolveRelativeTarget(file, imp.specifier);
        if (target?.startsWith("apps/server/src/domains/")) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier} (反向导 domains)`);
        }
        if (FORBIDDEN_POLICY_IMPORTS.has(imp.specifier)) {
          violations.push(`${path.relative(REPO_ROOT, file)} -> ${imp.specifier} (零 I/O 红线)`);
        }
      }
      const diskCalls = facts.diskCallHits
        .filter((hit) => POLICY_DISK_PRIMITIVES.has(hit.name))
        .map((hit) => hit.detail);
      if (diskCalls.length > 0) {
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

  it("freezes files over 380 lines (shrink-only; remove entries once split)", () => {
    const FROZEN_FILES_OVER_380 = new Set([
      "packages/shared/src/entities.ts",
      "apps/server/src/core/block-patcher.ts",
      "apps/server/src/core/command-assist.ts",
      "apps/server/src/core/command-concepts.ts",
      "apps/server/src/core/command-proposals.ts",
      "apps/server/src/core/command.ts",
      "apps/server/src/core/local-security.ts",
      "apps/server/src/core/validator.ts",
      "apps/server/src/domains/ai/discovery-job-runner.ts",
      "apps/server/src/domains/ai/discovery-pipeline.ts",
      "apps/server/src/domains/assist/relation-suggester.ts",
      "apps/server/src/domains/governance/change-proposal-service.ts",
      "apps/server/src/domains/governance/proposal-execution.ts",
      "apps/server/src/domains/ontology/service.ts",
      "apps/web/src/features/glossary/CertifiedConceptDetail.tsx",
      "apps/web/src/features/glossary/CertifiedDetailSections.tsx",
      "apps/web/src/features/glossary/ConceptFormFields.tsx",
      "apps/web/src/features/glossary/ConceptTableView.tsx",
      "apps/web/src/features/glossary/ConceptsOverview.tsx",
      "apps/web/src/features/glossary/DedupeCandidatesDrawer.tsx",
      "apps/web/src/features/glossary/RelationSuggestionsDrawer.tsx",
      "apps/web/src/features/sources/SelectionToolbar.tsx",
      "apps/web/src/features/sources/frontmatter-preview.ts",
      "apps/web/src/lib/api-client.ts",
    ]);

    const actualOver380 = new Map<string, number>();
    for (const file of [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ]) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const lineCount = fs
        .readFileSync(file, "utf8")
        .replace(/\r?\n$/, "")
        .split(/\r?\n/).length;
      if (lineCount > 380) {
        actualOver380.set(rel, lineCount);
      }
    }

    const violations: string[] = [];
    for (const [rel, lineCount] of actualOver380) {
      if (!FROZEN_FILES_OVER_380.has(rel)) {
        violations.push(`新增超过 380 行文件（禁止新增）: ${rel} (${lineCount} lines)`);
      }
    }
    for (const rel of FROZEN_FILES_OVER_380) {
      if (!actualOver380.has(rel)) {
        violations.push(`文件已 ≤ 380 行或已移除，请从 FROZEN_FILES_OVER_380 同步移除: ${rel}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces <= 200 lines per function/component with a shrink-only frozen baseline", () => {
    const FROZEN_FUNCTIONS_OVER_200 = new Set([
      "apps/server/src/domains/ai/discovery-pipeline.ts#runDiscovery",
      "apps/server/src/domains/discovery/remark-wikilink-discoverer.ts#discover",
      "apps/server/src/domains/documents/document-mentions.ts#buildDocumentMentionsProjection",
      "apps/server/src/domains/documents/scan.ts#scanLibraryCore",
      "apps/server/src/domains/documents/scan.ts#(anonymous)",
      "apps/web/src/AppWorkspace.tsx#AppWorkspace",
      "apps/web/src/components/shell/ActiveExpansionCard.tsx#ActiveExpansionCard",
      "apps/web/src/components/shell/AuthGate.tsx#AuthGate",
      "apps/web/src/components/shell/ManageLibrariesModal.tsx#ManageLibrariesModal",
      "apps/web/src/components/shell/ZoneDocTreePicker.tsx#ZoneDocTreePicker",
      "apps/web/src/features/glossary/AliasGlossaryDrawer.tsx#AliasGlossaryDrawer",
      "apps/web/src/features/glossary/CertifiedConceptDetail.tsx#CertifiedConceptDetail",
      "apps/web/src/features/glossary/CertifiedDetailMainSections.tsx#CertifiedDetailMainSections",
      "apps/web/src/features/glossary/ConceptDetailEditForm.tsx#ConceptDetailEditForm",
      "apps/web/src/features/glossary/ConceptTableView.tsx#ConceptTableView",
      "apps/web/src/features/glossary/ConceptTypesDrawer.tsx#ConceptTypesDrawer",
      "apps/web/src/features/glossary/ConceptsOverview.tsx#ConceptsOverview",
      "apps/web/src/features/glossary/CreateConceptDialog.tsx#CreateConceptDialog",
      "apps/web/src/features/glossary/DedupeCandidatesDrawer.tsx#DedupeCandidatesDrawer",
      "apps/web/src/features/glossary/GlossaryWorkspace.tsx#GlossaryWorkspace",
      "apps/web/src/features/glossary/PendingConceptDetail.tsx#PendingConceptDetail",
      "apps/web/src/features/glossary/PendingGroupSection.tsx#PendingGroupSection",
      "apps/web/src/features/glossary/PendingRelationsSection.tsx#PendingRelationsSection",
      "apps/web/src/features/glossary/RelationSuggestionsDrawer.tsx#RelationSuggestionsDrawer",
      "apps/web/src/features/glossary/SynonymClusterGroups.tsx#SynonymClusterGroups",
      "apps/web/src/features/glossary/WikiDraftSection.tsx#WikiDraftSection",
      "apps/web/src/features/glossary/ZoneDetailPage.tsx#ZoneDetailPage",
      "apps/web/src/features/glossary/ZoneFormCards.tsx#ZoneFormCards",
      "apps/web/src/features/governance/ProposalReviewDrawer.tsx#ProposalReviewDrawer",
      "apps/web/src/features/graph/GraphCanvas.tsx#GraphCanvas",
      "apps/web/src/features/graph/GraphView.tsx#GraphView",
      "apps/web/src/features/graph/graph-layout.ts#computeFullGraphLayout",
      "apps/web/src/features/search/GlobalSearchModal.tsx#GlobalSearchModal",
      "apps/web/src/features/search/SearchPassageCard.tsx#SearchPassageCard",
      "apps/web/src/features/search/SearchPassagePreviewPanel.tsx#SearchPassagePreviewPanel",
      "apps/web/src/features/settings/AiModelRow.tsx#AiModelRow",
      "apps/web/src/features/settings/BackupRestorePanel.tsx#BackupRestorePanel",
      "apps/web/src/features/settings/LogsPanel.tsx#LogsPanel",
      "apps/web/src/features/settings/McpTokensCard.tsx#McpTokensCard",
      "apps/web/src/features/settings/OrgDirectoryPanel.tsx#OrgDirectoryPanel",
      "apps/web/src/features/sources/ConceptHoverCard.tsx#ConceptHoverCard",
      "apps/web/src/features/sources/DocumentConceptReadingCard.tsx#DocumentConceptReadingCard",
      "apps/web/src/features/sources/DocumentDetailHeaderBar.tsx#DocumentDetailHeaderBar",
      "apps/web/src/features/sources/DocumentMentionedConceptsPanel.tsx#DocumentMentionedConceptsPanel",
      "apps/web/src/features/sources/DocumentTreeRows.tsx#DocumentTreeRows",
      "apps/web/src/features/sources/DocumentsInboxOverview.tsx#DocumentsInboxOverview",
      "apps/web/src/features/sources/ExcludedDirsCollapse.tsx#ExcludedDirsCollapse",
      "apps/web/src/features/sources/QuickCreateConceptForm.tsx#QuickCreateConceptForm",
      "apps/web/src/features/sources/SelectionToolbar.tsx#SelectionToolbar",
    ]);

    const actualOver200 = new Map<string, number>();
    for (const file of [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ]) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const text = fs.readFileSync(file, "utf8");
      const sf = ts.createSourceFile(
        rel,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node) => {
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isFunctionExpression(node) ||
            ts.isArrowFunction(node) ||
            ts.isMethodDeclaration(node)) &&
          node.body
        ) {
          const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          const span = end - start + 1;
          if (span > 200) {
            let name = "(anonymous)";
            if (node.name && ts.isIdentifier(node.name)) name = node.name.text;
            else if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
              name = node.parent.name.text;
            } else if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) {
              name = node.parent.name.text;
            }
            actualOver200.set(`${rel}#${name}`, span);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    const violations: string[] = [];
    for (const [key, span] of actualOver200) {
      if (!FROZEN_FUNCTIONS_OVER_200.has(key)) {
        violations.push(`新增超过 200 行函数（禁止新增）: ${key} (${span} lines)`);
      }
    }
    for (const key of FROZEN_FUNCTIONS_OVER_200) {
      if (!actualOver200.has(key)) {
        violations.push(`函数已 ≤ 200 行或已移除，请从 FROZEN_FUNCTIONS_OVER_200 同步移除: ${key}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

/**
 * v3.2 #65 子项 A 注入回归夹具（守卫 AST 化）：全部夹具在 os.tmpdir() 一次性生成
 * （测试隔离红线，绝不写仓库目录），与真实源码走**同一条**扫描判定路径。
 */
describe("Architecture guard AST injection fixtures (v3.2 #65-A, os.tmpdir() isolated)", () => {
  interface FixtureFile {
    readonly relPath: string;
    readonly content: string;
  }

  const FIXTURE_FILES: readonly FixtureFile[] = [
    // ① 域内直接 fs.writeFileSync（对照：必须拦）
    {
      relPath: "domains/alpha/direct-write.ts",
      content: [
        'import fs from "node:fs";',
        "export function writeDirect(target: string): void {",
        '  fs.writeFileSync(target, "payload");',
        "}",
      ].join("\n"),
    },
    // ② 别名 import 写盘（必须拦）
    {
      relPath: "domains/alpha/alias-write.ts",
      content: [
        'import { writeFileSync as wSync } from "node:fs";',
        "export function writeViaAlias(target: string): void {",
        '  wSync(target, "payload");',
        "}",
      ].join("\n"),
    },
    // ③ 方括号访问写盘（必须拦）
    {
      relPath: "domains/alpha/bracket-write.ts",
      content: [
        'import * as fsx from "node:fs";',
        "export function writeViaBracket(target: string): void {",
        '  fsx["writeFileSync"](target, "payload");',
        "}",
      ].join("\n"),
    },
    // ④ 流式写 + 整文件复制（必须拦）
    {
      relPath: "domains/alpha/stream-copy.ts",
      content: [
        'import { cpSync, createWriteStream } from "node:fs";',
        "export function streamAndCopy(): void {",
        '  createWriteStream("archive.tmp");',
        '  cpSync("a.src", "b.dst");',
        "}",
      ].join("\n"),
    },
    // ⑤ 注释误报 + 无关对象同名方法（不得报）
    {
      relPath: "domains/alpha/comment-traps.ts",
      content: [
        "// 迁移脚本示例：rename(...) 与 writeFileSync(...) 都只出现在本行注释里",
        "/* 块注释：fs.unlinkSync(oldPath) 也只是文档 */",
        "interface HistoryEntry {",
        "  rename: (next: string) => string;",
        "}",
        "export function rewriteHistory(next: string): string {",
        "  const history: HistoryEntry = { rename: (value) => value };",
        "  return history.rename(next);",
        "}",
      ].join("\n"),
    },
    // ⑥ 域内读文件（对照：Rule 2 只拦写，不拦读）
    {
      relPath: "domains/alpha/reader.ts",
      content: [
        'import fs from "node:fs";',
        "export function readText(file: string): string {",
        '  return fs.readFileSync(file, "utf8");',
        "}",
      ].join("\n"),
    },
    // ⑦ 非行首（跨行语句）import 造环：alpha -> beta（跨行 import 语句）
    {
      relPath: "domains/alpha/index.ts",
      content: 'export * from "./direct-write.js";\n',
    },
    {
      relPath: "domains/alpha/cross-domain-ref.ts",
      content: [
        'import fs from "node:fs";',
        "",
        "import {",
        "  pullBetaText,",
        '} from "../beta/index.js";',
        "",
        "export function pullCrossDomainText(): string {",
        '  return fs.readFileSync("beta.txt", "utf8");',
        "}",
        "",
        "export const betaTextRef = pullBetaText;",
      ].join("\n"),
    },
    // ⑧ 行首门面 import 造环（对照）：beta -> alpha（经 index 门面）
    {
      relPath: "domains/beta/index.ts",
      content: 'export * from "./multiline-import-cycle.js";\n',
    },
    {
      relPath: "domains/beta/multiline-import-cycle.ts",
      content: [
        'import { pullCrossDomainText } from "../alpha/cross-domain-ref.js";',
        "",
        "export function pullBetaText(): string {",
        "  return pullCrossDomainText();",
        "}",
      ].join("\n"),
    },
    {
      relPath: "domains/beta/facade-import-cycle.ts",
      content: [
        'import { pullBetaText } from "../alpha/index.js";',
        "",
        "export const facadeRef = pullBetaText;",
      ].join("\n"),
    },
    // ⑨ 路由直引 node:fs/promises 并注册写动作（Rule 5b / 8b-1 必须拦）
    {
      relPath: "routes/write-route.ts",
      content: [
        'import { writeFile } from "node:fs/promises";',
        "",
        "interface RouteApp {",
        "  post: (path: string, handler: unknown) => void;",
        "}",
        "",
        "export function registerWriteRoute(app: RouteApp): void {",
        '  app.post("/legacy-write", async () => {',
        '    await writeFile("sidecar.txt", "payload");',
        "  });",
        "}",
      ].join("\n"),
    },
    // ⑩ 路由引 node:fs（对照：必须拦）
    {
      relPath: "routes/plain-route.ts",
      content: [
        'import fs from "node:fs";',
        "",
        "interface RouteApp {",
        "  get: (path: string, handler: unknown) => void;",
        "}",
        "",
        "export function registerReadRoute(app: RouteApp): void {",
        '  app.get("/plain", () => fs.constants);',
        "}",
      ].join("\n"),
    },
    // ⑪ 纯净 core（对照：Rule 1 零违规）
    {
      relPath: "core/pure.ts",
      content: 'export const PURE_CONST = "pure";\n',
    },
  ];

  function writeFixtureTree(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-guard-ast-fx-"));
    // 夹具树复刻 apps/server/src 结构，使相对 import 目标解析与真实仓库同口径
    const srcRoot = path.join(root, "apps/server/src");
    for (const fixture of FIXTURE_FILES) {
      const abs = path.join(srcRoot, fixture.relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, fixture.content, "utf8");
    }
    return root;
  }

  const fixtureSrc = (fixtureRoot: string): string => path.join(fixtureRoot, "apps/server/src");

  it("flags aliased import, bracket access, stream/copy writes while spurning comments and unrelated objects (Rule 2)", () => {
    const fixtureRoot = writeFixtureTree();
    try {
      const violations = scanRule2Domains(path.join(fixtureSrc(fixtureRoot), "domains"));
      const rendered = violations.join("\n");

      // 必须拦：直接写 / 别名 import / 方括号访问 / 流式写 / cpSync
      expect(rendered).toContain("direct-write.ts");
      expect(rendered).toContain("writeFileSync()");
      expect(rendered).toContain("alias-write.ts");
      expect(rendered).toContain("wSync()");
      expect(rendered).toContain("bracket-write.ts");
      expect(rendered).toContain('fsx["writeFileSync"]()');
      expect(rendered).toContain("stream-copy.ts");
      expect(rendered).toContain("createWriteStream()");
      expect(rendered).toContain("cpSync()");

      // 注释里的 rename(...) / writeFileSync(...) 与无关对象的 history.rename() 一律不报
      expect(violations.some((v) => v.includes("comment-traps.ts"))).toBe(false);
      // 读文件不是写盘（对照）
      expect(violations.some((v) => v.includes("reader.ts"))).toBe(false);
      // 全部命中均落在预期夹具文件上
      expect(violations).toHaveLength(4);
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("flags fs.promises local variable alias writes (#77 / Rule 2)", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-guard-77-"));
    try {
      const domainDir = path.join(tmpRoot, "domains", "sample");
      fs.mkdirSync(domainDir, { recursive: true });
      fs.writeFileSync(
        path.join(domainDir, "alias-promises.ts"),
        [
          'import fs from "node:fs";',
          "export async function leak() {",
          "  const fsp = fs.promises;",
          '  await fsp.writeFile("/tmp/x.txt", "bad");',
          "}",
        ].join("\n"),
        "utf8",
      );
      const violations = scanRule2Domains(path.join(tmpRoot, "domains"));
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("fsp.writeFile()");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("parses multi-line (non-line-start) imports and facade imports into the same cycle (Rule 5c)", () => {
    const fixtureRoot = writeFixtureTree();
    try {
      const adjacency = collectDomainDependencyGraph(
        path.join(fixtureSrc(fixtureRoot), "domains"),
        makeTargetResolver(fixtureRoot),
      );
      // 跨行 import 语句与行首门面 import 都必须被 AST 正确解析成边
      expect(adjacency.get("alpha")).toContain("beta");
      expect(adjacency.get("beta")).toContain("alpha");
      expect(detectDomainCycles(adjacency)).toContain("alpha -> beta -> alpha");
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("flags route files importing node:fs (and node:fs/promises with a write call) (Rule 5b / 8b-1)", () => {
    const fixtureRoot = writeFixtureTree();
    try {
      const violations = scanRule5bRoutes(
        path.join(fixtureSrc(fixtureRoot), "routes"),
        RULE5B_FORBIDDEN_ROUTE_SPECS,
      );
      expect(violations.join("\n")).toContain("write-route.ts -> node:fs/promises");
      expect(violations.join("\n")).toContain("plain-route.ts -> node:fs");
      expect(violations).toHaveLength(2);
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("keeps a pure core fixture clean (Rule 1) and resolves dynamic imports from fixture sources", () => {
    const fixtureRoot = writeFixtureTree();
    try {
      expect(
        scanRule1Core(path.join(fixtureSrc(fixtureRoot), "core"), makeTargetResolver(fixtureRoot)),
      ).toEqual([]);
      const facts = parseGuardFacts(
        `${fixtureRoot}/dynamic.ts`,
        [
          "async function load(): Promise<unknown> {",
          '  const mod = await import("./side-module.js");',
          "  return mod;",
          "}",
        ].join("\n"),
      );
      expect(facts.imports.map((imp) => imp.specifier)).toContain("./side-module.js");
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("scans the real 425+ source files with zero false positives (baseline parity with the legacy regex scans)", () => {
    const realFiles = [
      ...collectTsFiles(SHARED_SRC),
      ...collectTsFiles(SERVER_SRC),
      ...collectTsFiles(WEB_SRC),
    ];
    expect(realFiles.length).toBeGreaterThanOrEqual(425);

    expect(scanRule1Core(path.join(SERVER_SRC, "core"))).toEqual([]);
    expect(scanRule2Domains(path.join(SERVER_SRC, "domains"))).toEqual([]);
    expect(
      scanRule3NoCommandImport(SERVER_SRC, ["discovery", "ai", "mcp", "org", "assist"]),
    ).toEqual([]);
    expect(scanRule4Web(WEB_SRC)).toEqual([]);
    expect(scanRule5aDomains(path.join(SERVER_SRC, "domains"))).toEqual([]);
    expect(scanRule5bRoutes(path.join(SERVER_SRC, "routes"), RULE5B_FORBIDDEN_ROUTE_SPECS)).toEqual(
      [],
    );
    expect(
      detectDomainCycles(collectDomainDependencyGraph(path.join(SERVER_SRC, "domains"))),
    ).toEqual([]);
  });
});
