import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { type AppType, createApp } from "../../src/app.js";
import { RISK_POLICY_TABLE } from "../../src/core/risk-policy.js";
import { loadGuardFacts, parseGuardFacts } from "./guard-ast.js";

const ROUTES_DIR = path.resolve(import.meta.dirname, "../../src/routes");

/**
 * Routes audit gate (M4 governance, contract 07 §二; M5 updated per ADR-039):
 * 1. Route files MUST reference HTTP paths exclusively via the shared API_PATHS
 *    constants — raw "/api/..." string literals are forbidden (prevents route drift).
 * 2. The same method + path MUST NOT be mounted twice.
 * 3. The expected mounted set is auto-derived from API_PATHS (single source). M5:
 *    DOCUMENTS / DOCUMENTS_REGISTER 已移除（POST /api/documents/register 废除、旧
 *    GET /api/documents 平铺列表由 GET /api/documents/tree 取代），新增 DOCUMENTS_TREE
 *    与 SETTINGS / SETTINGS_IGNORE_PATHS / SETTINGS_WATCHER 期望项——期望集随 API_PATHS
 *    自动推导，本测试逻辑不变；Agent-Server 完成路由迁移（删 register/平铺列表挂载、
 *    挂载新 tree 与 settings 路由）后转绿。
 */

function collectRouteFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ts$/.test(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

/** AST 字符串字面量扫描：仅代码内字面量（注释/模板插值文本不计），命中裸 /api 路径。 */
function scanRawApiPathLiterals(routesDir: string): string[] {
  const violations: string[] = [];
  for (const file of collectRouteFiles(routesDir)) {
    for (const literal of loadGuardFacts(file).stringLiterals) {
      if (literal.startsWith("/api") || literal.includes("/api/")) {
        violations.push(`${path.relative(routesDir, file)} -> "${literal}"`);
      }
    }
  }
  return violations;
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

/** required 模式挂载（Rule 9 逐路由未认证 401 巡检专用，与上方 disabled 形态零交集）。 */
function mountAuditedAppRequired(): { app: AppType; routes: MountedRoute[] } {
  const vault = createTempVault();
  const { app, services } = createApp({ libraryRealDir: vault.realDir, authMode: "required" });
  void services.system.initializeOnBoot();

  const routes = (app.routes as readonly { method: string; path: string }[])
    .filter((route) => route.method !== "ALL")
    .map((route) => ({ method: route.method, path: route.path }));

  return { app, routes };
}

async function requestMountedRoute(app: AppType, route: MountedRoute): Promise<Response> {
  if (route.method === "GET") {
    return app.request(route.path);
  }
  // `/mcp` 协议入口补合法回环 Host（合成 Request 无 Host 头会被网关按缺 Host 先拦 403，
  // 补齐后未认证落在 Bearer 门 401——与真机 @hono/node-server 语义一致，401 断言更强）。
  const isMcpEndpoint = route.path === API_PATHS.MCP_HTTP_ENDPOINT;
  return app.request(route.path, {
    method: route.method,
    headers: {
      "content-type": "application/json",
      ...(isMcpEndpoint ? { host: "127.0.0.1" } : {}),
    },
    ...(route.method === "DELETE" ? {} : { body: JSON.stringify({}) }),
  });
}

// M4 stage 3 promotion: search & wakeup are mounted as read-only GET routes,
// so their API_PATHS entries joined the expected mounted set below (sentinel removed).
const EXPECTED_GET_PATHS = [API_PATHS.SEARCH, API_PATHS.CONCEPT_WAKEUP] as const;

// 「声明即必挂」基线（M8 收口恢复全量）。唯一例外是 M10 过渡期豁免，见下方用例内
// `M10_TRANSITION_PENDING`：自收紧设计（`routes/mcp.ts` 落地即自动失效），非永久豁免。

/** Scans route files for `API_PATHS.<KEY>` constant references (AST member-access extraction). */
function collectApiPathKeysReferencedByRouteFiles(): Set<string> {
  const referenced = new Set<string>();
  for (const file of collectRouteFiles(ROUTES_DIR)) {
    for (const key of loadGuardFacts(file).apiPathKeys) {
      referenced.add(key);
    }
  }
  return referenced;
}

function expectedMountedPaths(): string[] {
  const referenced = collectApiPathKeysReferencedByRouteFiles();
  return Object.entries(API_PATHS)
    .filter(([key]) => referenced.has(key))
    .map(([, pathValue]) => pathValue);
}

describe("routes audit (API_PATHS single source & duplicate mount guard)", () => {
  it("forbids raw /api string literals in route files (must use API_PATHS constants)", () => {
    expect(scanRawApiPathLiterals(ROUTES_DIR)).toEqual([]);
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

    // Expected ⊆ actual: every endpoint referenced by a route file is mounted (引用即必挂).
    const missing = expectedMountedPaths().filter((pathValue) => !actualPaths.has(pathValue));
    expect(missing).toEqual([]);

    // Actual ⊆ API_PATHS: no undeclared route sneaks past the registry.
    const registered = new Set<string>(Object.values(API_PATHS));
    const undeclared = [...actualPaths].filter((pathValue) => !registered.has(pathValue));
    expect(undeclared).toEqual([]);
  });

  it("requires every declared API_PATHS entry to be referenced and mounted (zero pending exemptions)", () => {
    const referenced = collectApiPathKeysReferencedByRouteFiles();
    const declaredKeys = Object.keys(API_PATHS);
    const unreferenced = declaredKeys.filter((key) => !referenced.has(key));

    /**
     * 自收紧过渡豁免模式（ADR-053 / ADR-092）：
     * - Wave 1（Agent-Contract）先行声明新 API_PATHS 键、Wave 2（Agent-Server）落路由文件时，
     *   按 `{ routeFile, keys }` 登记；一旦 `routes/<routeFile>` 文件存在，对应键自动取消豁免并
     *   恢复全量「声明即必挂」（零手工清理、零残留假绿，禁止无条件豁免）。
     */
    const TRANSITION_ROUTE_EXEMPTIONS: ReadonlyArray<{
      readonly routeFile: string;
      readonly keys: readonly (keyof typeof API_PATHS)[];
    }> = [
      {
        routeFile: "mcp.ts",
        keys: [
          "MCP_HTTP_ENDPOINT",
          "MCP_CONNECTION_INFO",
          "MCP_TOKEN_ROTATE",
          "MCP_CHECK_ANSWERABLE",
        ],
      },
      {
        routeFile: "auth.ts",
        keys: [
          "AUTH_STATUS",
          "AUTH_BOOTSTRAP_OWNER",
          "AUTH_LOGIN",
          "AUTH_LOGOUT",
          "AUTH_OIDC_LOGIN",
          "AUTH_OIDC_CALLBACK",
        ],
      },
      {
        routeFile: "org.ts",
        keys: ["ORG_USERS", "ORG_DEPARTMENTS", "ORG_SYNC", "ORG_ACCOUNTS", "ORG_ACCOUNT_BY_ID"],
      },
      {
        routeFile: "backup.ts",
        keys: ["BACKUP_EXPORT", "BACKUP_RESTORE_CHECK", "BACKUP_RESTORE_RUN"],
      },
      {
        routeFile: "audit.ts",
        keys: ["AUDIT_CHAIN_VERIFY"],
      },
      {
        routeFile: "governance.ts",
        keys: [
          "GOVERNANCE_PROPOSALS",
          "GOVERNANCE_PROPOSAL_BY_ID",
          "GOVERNANCE_PROPOSAL_APPROVE",
          "GOVERNANCE_PROPOSAL_REJECT",
          "GOVERNANCE_PROPOSAL_WITHDRAW",
        ],
      },
      {
        // M18 Wave 1（Agent-Contract）先行声明，Wave 2（Agent-Server）落 routes/mcp-tokens.ts 后自动收紧
        routeFile: "mcp-tokens.ts",
        keys: ["MCP_TOKENS", "MCP_TOKEN_BY_ID"],
      },
      {
        // M23 Wave 1 先行声明，Wave 2 落 routes/assist.ts 后自动取消豁免恢复「声明即必挂」
        routeFile: "assist.ts",
        keys: [
          "ASSIST_DEDUPE",
          "ASSIST_DEDUPE_ACCEPT",
          "ASSIST_DEDUPE_BATCH_ACCEPT",
          "ASSIST_DEDUPE_REJECT",
          "ASSIST_RELATION_SUGGESTIONS",
          "ASSIST_RELATION_PREVIEW",
          "ASSIST_RELATION_ACCEPT",
          "ASSIST_RELATION_REJECT",
        ],
      },
    ];
    const excused = new Set<string>(
      TRANSITION_ROUTE_EXEMPTIONS.flatMap(({ routeFile, keys }) =>
        fs.existsSync(path.join(ROUTES_DIR, routeFile)) ? [] : keys,
      ),
    );
    // M17 Wave 1 过渡豁免：一旦 routes/system.ts 引用 SYSTEM_CHANGES_SINCE 即自动收紧
    const systemRouteSrc = fs.readFileSync(path.join(ROUTES_DIR, "system.ts"), "utf8");
    if (!systemRouteSrc.includes("SYSTEM_CHANGES_SINCE")) {
      excused.add("SYSTEM_CHANGES_SINCE");
    }
    // v3.1 M25 Wave 1 过渡豁免已于终验裁决（#64 硬伤 5）整段删除：6 条新路由均已挂载，
    // 保留豁免会构成「误删路由不报警」的永久盲区（零兼容层铁律）。
    const blocking = unreferenced.filter((key) => !excused.has(key));
    expect(blocking).toEqual([]);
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

/**
 * Rule 8 写路由巡检框架（1.0 新增，ADR-050 / ADR-053，contract 07 §2.1 API 门）：
 * - 8b-1：所有注册非 GET 路由的文件必须经由 domain 服务门面（内部封装 Command 5 道
 *   关卡）发起写，物理禁止直引 fs / better-sqlite3 / write-file-atomic / core/command
 *   （既有 Rule 5 保持，本框架补「写路由必经门面」方向）；
 * - 8b-2：`POST /mcp` 中间件框架——`routes/mcp.ts` 文件存在时（M10 落地后自动收紧）
 *   必须包含 Origin/Host 校验（403）与 Bearer 令牌校验（401 严拒不降级）的关键实现；
 *   文件尚不存在时框架自然通过，绝不误报。
 */
describe("Rule 8 write-route & /mcp middleware guard framework (ADR-050/053)", () => {
  const FORBIDDEN_DIRECT_SPECS =
    /\b(?:core\/command[a-z-]*|core\/sqlite-[a-z-]+|core\/collab-sqlite-[a-z-]+|core\/backup-fs|core\/audit-chain|core\/auth-[a-z-]+|core\/passage-links-store)\.(?:js|ts)?$/;

  /** 8b-1 扫描原语（目录参数化：真实 routes 与 os.tmpdir() 注入夹具共用判定路径）。 */
  function scanRule8b1WriteRoutes(routesDir: string): string[] {
    const violations: string[] = [];
    const forbiddenImports = new Set([
      "fs",
      "node:fs",
      "fs/promises",
      "node:fs/promises",
      "better-sqlite3",
      "write-file-atomic",
    ]);
    for (const file of collectRouteFiles(routesDir)) {
      const facts = loadGuardFacts(file);
      const rel = path.relative(routesDir, file);
      for (const imp of facts.imports) {
        if (forbiddenImports.has(imp.specifier)) {
          violations.push(`${rel} -> ${imp.specifier}`);
        }
        if (FORBIDDEN_DIRECT_SPECS.test(imp.specifier)) {
          violations.push(
            `${rel} -> ${imp.specifier} (写路由严禁绕过 domain 门面直引 Command/底层存储)`,
          );
        }
      }
      if (!facts.registersWriteRoute) {
        continue;
      }
      // 引用任一 domain 模块（index 门面或其内部服务文件）即视为经由 domain 层发起写
      const importsDomainFacade = facts.imports.some(
        (imp) => imp.specifier.startsWith(".") && /\/domains\//.test(imp.specifier),
      );
      if (!importsDomainFacade) {
        violations.push(`${rel} 注册了写路由但未引用任何 domain 服务门面（API 门要求）`);
      }
    }
    return violations;
  }

  it("8b-1: write-route files go through a domain service facade and never touch fs/sqlite/atomic-write/core-command", () => {
    expect(scanRule8b1WriteRoutes(ROUTES_DIR)).toEqual([]);
  });

  it("8b-1 AST injection: raw fs-promises import & undeclared /api literal in a fixture route are flagged, comment mentions are not (os.tmpdir())", () => {
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-routes-audit-fx-"));
    try {
      // 注释里的 /api/system/status 只是文档，不得报
      const commentOnlyRoute = path.join(fixtureDir, "comment-only-route.ts");
      fs.writeFileSync(
        commentOnlyRoute,
        [
          'import { API_PATHS } from "@cheeses/shared";',
          "// 历史说明：曾暴露 GET /api/system/status 裸路径，现已统一走常量。",
          "export const routeRef = API_PATHS.SYSTEM_STATUS;",
        ].join("\n"),
        "utf8",
      );
      expect(scanRawApiPathLiterals(fixtureDir)).toEqual([]);

      // 代码内裸 /api 字面量（必须拦）
      const rawLiteralRoute = path.join(fixtureDir, "raw-literal-route.ts");
      fs.writeFileSync(
        rawLiteralRoute,
        'export const legacyPath = "/api/v2/legacy-write";\n',
        "utf8",
      );
      const literalViolations = scanRawApiPathLiterals(fixtureDir);
      expect(literalViolations).toHaveLength(1);
      expect(literalViolations[0]).toContain("/api/v2/legacy-write");

      // 直引 node:fs/promises（Rule 5b / 8b-1 必须拦）
      const fsPromisesRoute = path.join(fixtureDir, "fs-promises-route.ts");
      fs.writeFileSync(
        fsPromisesRoute,
        [
          'import { writeFile } from "node:fs/promises";',
          "",
          "interface RouteApp {",
          "  post: (path: string, handler: unknown) => void;",
          "}",
          "",
          "export function register(app: RouteApp): void {",
          '  app.post("/api/legacy", async () => {',
          '    await writeFile("sidecar.txt", "payload");',
          "  });",
          "}",
        ].join("\n"),
        "utf8",
      );
      const b1Violations = scanRule8b1WriteRoutes(fixtureDir);
      expect(b1Violations.join("\n")).toContain("fs-promises-route.ts -> node:fs/promises");
      // 注册了写动作却未引用 domain 门面（同样必须拦）
      expect(b1Violations.join("\n")).toContain("注册了写路由但未引用任何 domain 服务门面");
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  it("8b-2: POST /mcp middleware framework tightens automatically once routes/mcp.ts lands (M10)", () => {
    const mcpRouteFile = path.join(ROUTES_DIR, "mcp.ts");
    if (!fs.existsSync(mcpRouteFile)) {
      // M10 前文件不存在：框架形态自然通过
      expect(fs.existsSync(path.join(ROUTES_DIR, "mcp.ts"))).toBe(false);
      return;
    }
    const source = fs.readFileSync(mcpRouteFile, "utf8");
    expect(source).toMatch(/Origin/i);
    expect(source).toMatch(/Host/i);
    expect(source).toMatch(/Bearer|authorization/i);
    expect(source).toMatch(/\b401\b/);
    expect(source).toMatch(/\b403\b/);
    // MCP 令牌校验必须来自本机 Bearer 令牌（不得降级为无鉴权放行）
    expect(source).not.toMatch(/skipAuth|bypassAuth|noAuth/i);
  });
});

/**
 * v1.3 访问策略路由门禁（ADR-073，v1.3.md §3.1 L1 守卫 / AC-R13-03）：
 * `PATCH /api/settings/access-policy` 是 ontology.yaml 真身的正式写通道，必须同时满足：
 * - LocalOwner 写门（路由级 `requireLocalOwner` 显式调用）；
 * - `.strict()` 载荷校验（经 shared `UpdateAccessPolicyRequestSchema` 单源解析）；
 * - 经 domain 门面发起 Command 写（Rule 8b-1 既有框架对本文件写路由已强制 domains 引用，
 *   此处补策略路由的显式点检，防未来新增 handler 绕过门面）。
 */
describe("Rule 8 v1.3 access-policy route gate (ADR-073)", () => {
  it("PATCH SETTINGS_ACCESS_POLICY enforces LocalOwner + strict schema + domain facade wiring", () => {
    const settingsRouteFile = path.join(ROUTES_DIR, "settings.ts");
    const source = fs.readFileSync(settingsRouteFile, "utf8");
    expect(source).toContain("API_PATHS.SETTINGS_ACCESS_POLICY");
    expect(source).toMatch(/\.patch\s*\(\s*API_PATHS\.SETTINGS_ACCESS_POLICY/);
    // LocalOwner 写门：PATCH handler 内显式 requireLocalOwner
    const patchBlock = source.slice(source.indexOf("API_PATHS.SETTINGS_ACCESS_POLICY"));
    expect(patchBlock).toMatch(/requireLocalOwner\s*\(/);
    // .strict() 单源校验：shared UpdateAccessPolicyRequestSchema 经 parseJsonBody 解析
    expect(patchBlock).toMatch(/UpdateAccessPolicyRequestSchema/);
    expect(patchBlock).toMatch(/parseJsonBody\s*\(/);
    // 写动作经 AccessPolicyService（domain 门面 → Command 5 道关卡）发起
    expect(patchBlock).toMatch(/accessPolicy\.updateAccessPolicy\s*\(/);
  });
});

/**
 * Rule 9（v2.0 M15，ARCHITECTURE §3.2 / ADR-091 / 契约 06 §6.1）：
 * 1. 组合根 app.ts 必须全局挂载 `createAuthMiddleware(services.authStack)`，在 `required`
 *    模式下未认证访问受保护路由（GET 与写路由）统一返 401 UNAUTHORIZED；
 * 2. 除显式不入哈希链豁免表外，所有经 CommandService 的写操作均透传 `actor_user_id`
 *    写入 `hash_audit_entries`。
 */
const RULE9_AUDIT_CHAIN_EXEMPTIONS = new Set<string>([
  `POST ${API_PATHS.AUTH_LOGIN}`,
  `POST ${API_PATHS.AUTH_LOGOUT}`,
  `POST ${API_PATHS.AI_DISCOVERY_RUN}`,
  `POST ${API_PATHS.AI_WIKI_DRAFT}`,
  `DELETE ${API_PATHS.AI_WIKI_DRAFT_BY_CONCEPT}`,
  `POST ${API_PATHS.AI_MODELS_TEST}`,
  `POST ${API_PATHS.CONCEPTS_PENDING}`,
  `POST ${API_PATHS.CONCEPT_CLUSTER_SPLIT}`,
]);

describe("Rule 9 service auth & caller audit chain guard (v2.0 M15)", () => {
  it("keeps the explicit Rule 9 audit-chain exemption table exact", () => {
    expect(RULE9_AUDIT_CHAIN_EXEMPTIONS.size).toBe(8);
  });

  it("mounts AuthStack globally and rejects unauthenticated protected requests in required mode", async () => {
    const appSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../src/app.ts"),
      "utf8",
    );
    expect(appSource).toMatch(/base\.use\s*\(\s*["']\*["']\s*,\s*createAuthMiddleware\s*\(/);

    const vault = createTempVault();
    const { app } = createApp({ libraryRealDir: vault.realDir, authMode: "required" });
    const getRes = await app.request(API_PATHS.CONCEPTS);
    expect(getRes.status).toBe(401);
    const postRes = await app.request(API_PATHS.CONCEPTS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(postRes.status).toBe(401);
  });

  it("wires CommandService to collab.sqlite + AuditChainManager so writes record actor_user_id", async () => {
    const commandSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../src/core/command.ts"),
      "utf8",
    );
    expect(commandSource).toContain("runAuditedCommandWrite");
    const vault = createTempVault();
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();
    await services.command.createConcept({
      name: "Rule9AuditConcept",
      summary: "验证 Rule 9 审计链写入",
      key_points: ["要点一"],
      domain_ids: [],
      aliases: [],
      tags: [],
      properties: {},
    });
    const verify = services.auditChain.verifyChain();
    expect(verify.valid).toBe(true);
    expect(verify.total_entries).toBeGreaterThanOrEqual(1);
    services.collab.close();
  });

  it("passes c.get('auth') in all user-facing read routes subject to author isolation (ADR-094)", () => {
    /**
     * 两层口径澄清（M18 纠偏清单 2）：本用例是「不传 c.get('auth') 也不涉作者隔离」的
     * **静态断言层**，仅抽查承担作者隔离的读路由文件；纯派生只读缓冲（数据观测
     * observability、活动信息流 activity 等）按编号取已确认概念、不涉候选，允许不取
     * auth——但它们仍过全局 AuthStack、未认证一样返 401（由下方逐路由 401 巡检层把守，
     * 两层互不豁免、不可互相替代）。
     */
    const routesDir = path.resolve(import.meta.dirname, "../../src/routes");
    const checkedFiles = [
      "documents.ts",
      "search.ts",
      "concepts.ts",
      "graph.ts",
      "domains.ts",
      "assist.ts",
    ];
    for (const fileName of checkedFiles) {
      const src = fs.readFileSync(path.join(routesDir, fileName), "utf8");
      expect(
        src.includes('c.get("auth")') || src.includes("c.get('auth')"),
        `${fileName} must pass c.get("auth") to enforce ADR-094 author isolation`,
      ).toBe(true);
    }
  });

  /**
   * Rule 9 逐路由鉴权巡检（M18 加固 / 纠偏清单 2）：自动枚举组合根实际挂载的全部路由，
   * 对每条发未认证请求断言 401。显式豁免表只允许真正的公开认证入口（见各条注释理由）；
   * 401 断言层与上方 c.get('auth') 静态抽查层互不替代。
   */
  const RULE9_UNAUTH_EXEMPTIONS: Readonly<Record<string, { expected: number[]; reason: string }>> =
    {
      [`GET ${API_PATHS.AUTH_STATUS}`]: {
        expected: [200],
        reason: "登录页需匿名探测 needs_bootstrap（契约 07 §4.2 公开入口）",
      },
      [`POST ${API_PATHS.AUTH_LOGIN}`]: {
        expected: [401, 422],
        reason: "凭据校验本体即公开入口（坏凭据恒 401 不降级；空载荷 422 由单源 Schema 产出）",
      },
      [`POST ${API_PATHS.AUTH_LOGOUT}`]: {
        expected: [200],
        reason: "登出幂等公开（未登录登出无副作用），Rule 9 审计链豁免同源",
      },
      [`POST ${API_PATHS.AUTH_BOOTSTRAP_OWNER}`]: {
        expected: [403, 422],
        reason: "首启一次性 bootstrap_token 门本体公开（错 token 403；空载荷 422）",
      },
      [`GET ${API_PATHS.AUTH_OIDC_LOGIN}`]: {
        expected: [404],
        reason: "OIDC v2.0 默认关闭（不参与验收，3.0 启用）：关闭态返 404 NOT_FOUND",
      },
      [`GET ${API_PATHS.AUTH_OIDC_CALLBACK}`]: {
        expected: [404],
        reason: "OIDC v2.0 默认关闭：关闭态返 404 NOT_FOUND",
      },
    };

  it("keeps the unauthenticated sweep exemption table restricted to public auth entries", () => {
    const allowedPaths = new Set<string>([
      API_PATHS.AUTH_STATUS,
      API_PATHS.AUTH_LOGIN,
      API_PATHS.AUTH_LOGOUT,
      API_PATHS.AUTH_BOOTSTRAP_OWNER,
      API_PATHS.AUTH_OIDC_LOGIN,
      API_PATHS.AUTH_OIDC_CALLBACK,
    ]);
    for (const key of Object.keys(RULE9_UNAUTH_EXEMPTIONS)) {
      const routePath = key.slice(key.indexOf(" ") + 1);
      expect(allowedPaths.has(routePath), `豁免表越界：${key}`).toBe(true);
    }
  });

  it("returns 401 for every mounted route without credentials in required mode (per-route sweep)", async () => {
    const { app, routes } = mountAuditedAppRequired();
    expect(routes.length).toBeGreaterThan(0);
    const unexpected: string[] = [];
    const seen = new Set<string>();
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const res = await requestMountedRoute(app, route);
      const exemption = RULE9_UNAUTH_EXEMPTIONS[key];
      if (exemption) {
        if (!exemption.expected.includes(res.status)) {
          unexpected.push(
            `${key} -> ${res.status}（豁免期望建议 ${exemption.expected.join("/")}）`,
          );
        }
        continue;
      }
      if (res.status !== 401) {
        unexpected.push(`${key} -> ${res.status}（未认证必须 401）`);
      }
    }
    expect(unexpected).toEqual([]);
  });

  it("validates RISK_POLICY_TABLE covers key write endpoints with valid risk_tier (Rule 9 / M17)", () => {
    const actionIds = new Set<string>();
    for (const entry of RISK_POLICY_TABLE) {
      expect(entry.action_id.length).toBeGreaterThan(0);
      expect(actionIds.has(entry.action_id), `duplicate action_id: ${entry.action_id}`).toBe(false);
      actionIds.add(entry.action_id);
      expect(["L1", "L2", "L3"]).toContain(entry.risk_tier);
      expect(["POST", "PATCH", "PUT", "DELETE"]).toContain(entry.method);
      expect(entry.path_pattern.startsWith("/api/")).toBe(true);
    }

    const coveredPaths = new Set(RISK_POLICY_TABLE.map((e) => e.path_pattern));
    const requiredWritePaths = [
      API_PATHS.CONCEPTS,
      API_PATHS.CONCEPT_BY_ID,
      API_PATHS.CONCEPTS_CONFIRM,
      API_PATHS.CONCEPTS_BATCH_CONFIRM,
      API_PATHS.CONCEPTS_REJECT,
      API_PATHS.CONCEPTS_BATCH_REJECT,
      API_PATHS.CONCEPT_WIKI_APPLY,
      API_PATHS.CONCEPT_CLUSTER_ACCEPT,
      API_PATHS.RELATIONS,
      API_PATHS.RELATION_BY_ID,
      API_PATHS.DOMAINS,
      API_PATHS.DOMAIN_STEWARDS,
      API_PATHS.ORG_SYNC,
      API_PATHS.BACKUP_EXPORT,
      API_PATHS.GOVERNANCE_PROPOSALS,
      API_PATHS.GOVERNANCE_PROPOSAL_APPROVE,
      API_PATHS.ASSIST_DEDUPE_ACCEPT,
      API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT,
      API_PATHS.ASSIST_DEDUPE_REJECT,
      API_PATHS.ASSIST_RELATION_ACCEPT,
      API_PATHS.ASSIST_RELATION_REJECT,
    ];
    for (const reqPath of requiredWritePaths) {
      expect(coveredPaths.has(reqPath), `RISK_POLICY_TABLE missing ${reqPath}`).toBe(true);
    }
  });

  it("verifies retired manual passage-link write routes are unmounted and absent from RISK_POLICY_TABLE (M36 D22)", async () => {
    const retiredEntries = RISK_POLICY_TABLE.filter((e) =>
      ["passage_link.create", "passage_link.delete", "passage_link.rebind"].includes(e.action_id),
    );
    expect(retiredEntries).toHaveLength(0);

    const vault = createTempVault("cheeses-retired-links-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    try {
      const postRes = await app.request("/api/passages/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const delRes = await app.request("/api/passages/links/any-id", { method: "DELETE" });
      const patchRes = await app.request("/api/passages/links/any-id/rebind", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(postRes.status).toBe(404);
      expect(delRes.status).toBe(404);
      expect(patchRes.status).toBe(404);
    } finally {
      services.collab.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
    }
  });
});
