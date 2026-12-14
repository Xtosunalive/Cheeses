import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * 架构守卫共享 AST 解析原语（v3.2 #65 子项 A）：以仓库既有 `typescript` 的
 * `ts.createSourceFile` 统一替换守卫测试内散落的正则 import 提取、磁盘写调用识别与
 * 字符串字面量提取。本文件只做**解析**（import / 调用 / 字面量事实抽取与绑定消解），
 * Rule 1–9 的判定语义仍完整保留在两个守卫测试文件内，逐条对照迁移、零语义变化。
 * - 解析结果按文件路径缓存（同一测试文件内多条规则共用一次解析，耗时与原正则方案同数量级）；
 * - 严禁在本文件引入判定结论——新增守卫语义请改对应测试并同步注入夹具。
 */

interface GuardImportEntry {
  readonly specifier: string;
  readonly isTypeOnly: boolean;
  /** bare = 侧效 import / export-from / 动态 import；named / default / namespace 为运行时绑定。 */
  readonly kind: "bare" | "named" | "default" | "namespace";
  readonly localName: string | null;
  readonly importedName: string | null;
}

interface GuardCallHit {
  /** 命中的原语名（别名 import 消解回原名，如 wSync() → writeFileSync）。 */
  readonly name: string;
  /** 展示形态（wSync() / fs["writeFileSync"]() / fs.writeFileSync()）。 */
  readonly detail: string;
}

export interface GuardFileFacts {
  readonly imports: readonly GuardImportEntry[];
  /** 调用名落在磁盘原语全集（Rule 2 写集 ∪ policy 纯函数读/写集）内的调用点。 */
  readonly diskCallHits: readonly GuardCallHit[];
  /** 全部字符串字面量与模板字面量文本片段（不含注释）。 */
  readonly stringLiterals: readonly string[];
  /** `API_PATHS.<KEY>` 属性访问引用的 KEY 集。 */
  readonly apiPathKeys: readonly string[];
  /** 是否存在 `.post( / .patch( / .delete( / .put(` 形态的写路由注册调用。 */
  readonly registersWriteRoute: boolean;
  /** `name: "x"` / `name = "x"` / `registerTool("x"` 静态可提取的工具名字面量。 */
  readonly toolNameLiterals: readonly string[];
}

/** Rule 5b / 8b-1 视为文件系统模块的导入说明符（routes 路由层禁直引）。 */
const FS_MODULE_SPECIFIERS = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises"]);

/** Rule 2（domains 禁直写落盘）写原语集——与既有正则判定清单逐项一致。 */
export const RULE2_WRITE_PRIMITIVES = new Set([
  "writeFileSync",
  "appendFileSync",
  "renameSync",
  "rmSync",
  "unlinkSync",
  "mkdirSync",
  "writeFile",
  "appendFile",
  "rename",
  "unlink",
  "createWriteStream",
  "cpSync",
  "copyFileSync",
  "symlinkSync",
  "linkSync",
  "truncateSync",
  "mkdtempSync",
]);

/** v1.3 policy 纯函数零 I/O 红线的磁盘原语集（读 + 写，与既有正则判定清单逐项一致）。 */
export const POLICY_DISK_PRIMITIVES = new Set([
  ...RULE2_WRITE_PRIMITIVES,
  "readFileSync",
  "readdirSync",
  "statSync",
  "openSync",
  "existsSync",
]);

const WRITE_ROUTE_METHODS = new Set(["post", "patch", "delete", "put"]);
const TOOL_NAME_LITERAL_RE = /^[A-Za-z0-9_]+$/;
const API_PATH_KEY_RE = /^[A-Z0-9_]+$/;

const factsCache = new Map<string, GuardFileFacts>();

/** 递归收集目录下全部 .ts/.tsx 文件（与守卫测试既有实现一致）。 */
export function collectTsFiles(dir: string): string[] {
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

/** 读取真实源文件并返回缓存后的守卫事实。 */
export function loadGuardFacts(filePath: string): GuardFileFacts {
  const cached = factsCache.get(filePath);
  if (cached) return cached;
  const facts = parseGuardFacts(filePath, fs.readFileSync(filePath, "utf8"));
  factsCache.set(filePath, facts);
  return facts;
}

/** 解析夹具源码文本为守卫事实（夹具目录在 os.tmpdir()，路径唯一，可安全缓存）。 */
export function parseGuardFacts(cacheKey: string, source: string): GuardFileFacts {
  const cached = factsCache.get(cacheKey);
  if (cached) return cached;
  const facts = extractFacts(source);
  factsCache.set(cacheKey, facts);
  return facts;
}

function extractFacts(source: string): GuardFileFacts {
  const sourceFile = ts.createSourceFile(
    "guard-scan.ts",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );

  const imports: GuardImportEntry[] = [];
  const diskCallHits: GuardCallHit[] = [];
  const stringLiterals: string[] = [];
  const apiPathKeys = new Set<string>();
  const toolNameLiterals = new Set<string>();
  let registersWriteRoute = false;

  interface Binding {
    readonly specifier: string;
    readonly importedName: string | null;
    readonly kind: "named" | "default" | "namespace";
  }
  const bindings = new Map<string, Binding>();

  // Pass 1: 收集全部 import 事实与运行时绑定（import 提升语义，先于调用扫描）。
  const visitImports = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const clause = node.importClause;
      // 仅侧效 import（无 importClause）补 bare 条目；具名/默认/命名空间绑定各自携带 specifier，
      // 避免「import { x } from "y"」被计入两条重复条目。
      if (!clause) {
        imports.push({
          specifier,
          isTypeOnly: false,
          kind: "bare",
          localName: null,
          importedName: null,
        });
      }
      if (clause && clause.isTypeOnly === true) {
        imports.push({
          specifier,
          isTypeOnly: true,
          kind: "bare",
          localName: null,
          importedName: null,
        });
      } else if (clause) {
        if (clause.name) {
          bindings.set(clause.name.text, { specifier, importedName: null, kind: "default" });
          imports.push({
            specifier,
            isTypeOnly: false,
            kind: "default",
            localName: clause.name.text,
            importedName: null,
          });
        }
        const namedBindings = clause.namedBindings;
        if (namedBindings && ts.isNamespaceImport(namedBindings)) {
          bindings.set(namedBindings.name.text, {
            specifier,
            importedName: null,
            kind: "namespace",
          });
          imports.push({
            specifier,
            isTypeOnly: false,
            kind: "namespace",
            localName: namedBindings.name.text,
            importedName: null,
          });
        } else if (namedBindings && ts.isNamedImports(namedBindings)) {
          for (const element of namedBindings.elements) {
            const localName = element.name.text;
            const importedName =
              element.propertyName && ts.isIdentifier(element.propertyName)
                ? element.propertyName.text
                : localName;
            bindings.set(localName, { specifier, importedName, kind: "named" });
            imports.push({
              specifier,
              isTypeOnly: false,
              kind: "named",
              localName,
              importedName,
            });
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        isTypeOnly: node.isTypeOnly === true,
        kind: "bare",
        localName: null,
        importedName: null,
      });
    }
    ts.forEachChild(node, visitImports);
  };
  ts.forEachChild(sourceFile, visitImports);

  const rootIdentifier = (expr: ts.Expression): string | null => {
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) return rootIdentifier(expr.expression);
    return null;
  };

  // Pass 1.5 (#77): 收集 fs / fs.promises 局部变量中转别名（如 `const fsp = fs.promises`）。
  const fsAliases = new Set<string>();
  const isDirectFsBinding = (local: string): boolean => {
    const bound = bindings.get(local);
    return bound !== undefined && FS_MODULE_SPECIFIERS.has(bound.specifier);
  };
  const visitAliases = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const root = rootIdentifier(node.initializer);
      if (root !== null && (isDirectFsBinding(root) || fsAliases.has(root))) {
        fsAliases.add(node.name.text);
      }
    }
    ts.forEachChild(node, visitAliases);
  };
  ts.forEachChild(sourceFile, visitAliases);

  const isFsBinding = (local: string): boolean => {
    return isDirectFsBinding(local) || fsAliases.has(local);
  };

  // Pass 2: 调用 / 字面量 / 属性访问扫描。
  const visitCalls = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;
      if (WRITE_ROUTE_METHODS.has(prop)) {
        registersWriteRoute = true;
      }
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "API_PATHS" &&
        API_PATH_KEY_RE.test(prop)
      ) {
        apiPathKeys.add(prop);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) {
          imports.push({
            specifier: arg.text,
            isTypeOnly: false,
            kind: "bare",
            localName: null,
            importedName: null,
          });
        }
      } else if (ts.isIdentifier(callee)) {
        const local = callee.text;
        const bound = bindings.get(local);
        const effective = bound?.kind === "named" ? (bound.importedName ?? local) : local;
        if (POLICY_DISK_PRIMITIVES.has(effective)) {
          diskCallHits.push({ name: effective, detail: `${local}()` });
        }
        if (local === "registerTool") {
          const arg = node.arguments[0];
          if (arg && ts.isStringLiteral(arg) && TOOL_NAME_LITERAL_RE.test(arg.text)) {
            toolNameLiterals.add(arg.text);
          }
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        const prop = callee.name.text;
        if (POLICY_DISK_PRIMITIVES.has(prop)) {
          const root = rootIdentifier(callee.expression);
          if (root !== null && isFsBinding(root)) {
            diskCallHits.push({ name: prop, detail: `${root}.${prop}()` });
          }
        }
      } else if (
        ts.isElementAccessExpression(callee) &&
        ts.isStringLiteral(callee.argumentExpression)
      ) {
        const prop = callee.argumentExpression.text;
        if (POLICY_DISK_PRIMITIVES.has(prop)) {
          const root = rootIdentifier(callee.expression);
          if (root !== null && isFsBinding(root)) {
            diskCallHits.push({ name: prop, detail: `${root}["${prop}"]()` });
          }
        }
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      stringLiterals.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      stringLiterals.push(node.head.text);
      for (const span of node.templateSpans) {
        stringLiterals.push(span.literal.text);
      }
    } else if (
      (ts.isPropertyAssignment(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isEnumMember(node) ||
        ts.isVariableDeclaration(node)) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "name" &&
      node.initializer !== undefined &&
      ts.isStringLiteral(node.initializer) &&
      TOOL_NAME_LITERAL_RE.test(node.initializer.text)
    ) {
      toolNameLiterals.add(node.initializer.text);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      node.left.text === "name" &&
      ts.isStringLiteral(node.right) &&
      TOOL_NAME_LITERAL_RE.test(node.right.text)
    ) {
      toolNameLiterals.add(node.right.text);
    }
    ts.forEachChild(node, visitCalls);
  };
  ts.forEachChild(sourceFile, visitCalls);

  return {
    imports,
    diskCallHits,
    stringLiterals,
    apiPathKeys: [...apiPathKeys].sort(),
    registersWriteRoute,
    toolNameLiterals: [...toolNameLiterals].sort(),
  };
}
