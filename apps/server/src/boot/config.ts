import fs from "node:fs";
import path from "node:path";
import { type AuthMode, AuthModeSchema, CheesesError } from "@cheeses/shared";
import { LibraryRegistry, resolveDefaultRegistryPath } from "../core/library-registry.js";

export type CookieSecureMode = "auto" | "true" | "false";

interface OidcConfig {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

export interface ServerConfig {
  readonly libraryDir: string;
  readonly libraryRealDir: string;
  readonly libraryName: string;
  readonly host: string;
  readonly port: number;
  readonly authMode: AuthMode;
  readonly cookieSecure: CookieSecureMode;
  readonly trustProxy: boolean;
  readonly sessionSecret: string;
  readonly oidc: OidcConfig | null;
  readonly trustedHosts: readonly string[];
  readonly trustedOrigins: readonly string[];
  /**
   * v2.0 M18（ADR-094 / R19）：`/mcp` 网关受信集合的**最终生效形态** =
   * 回环默认集 ∪ `CHEESES_TRUSTED_HOSTS / CHEESES_TRUSTED_ORIGINS` 显式配置。
   * fail-closed：未配置任何显式项时仅含回环（绝不变相全开）；Wave 2 `routes/mcp.ts`
   * 经 `isTrustedMcpHost / isTrustedMcpOrigin` 消费，禁止自行重造白名单。
   */
  readonly mcpTrustedHosts: readonly string[];
  readonly mcpTrustedOrigins: readonly string[];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/** 回环 Origin 默认形态（未配置 `CHEESES_TRUSTED_ORIGINS` 时 `/mcp` 仅放行这些）。 */
const LOOPBACK_ORIGIN_ENTRIES = ["http://127.0.0.1", "http://localhost", "http://[::1]"] as const;

export function isLoopbackHost(rawHost: string): boolean {
  const normalized = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * 解析 Host 头形态（裸主机名 / `host:port` / `[ipv6]:port`）为主机名 + 端口：
 * 端口缺省返回 null（语义 = 任意端口）。IPv6 去除方括号后统一比较。
 */
function splitTrustedHostEntry(entry: string): { host: string; port: string | null } {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return { host: "", port: null };
  }
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end <= 1) {
      return { host: "", port: null };
    }
    const host = trimmed.slice(1, end);
    const rest = trimmed.slice(end + 1);
    if (rest === "") {
      return { host, port: null };
    }
    if (rest.startsWith(":") && /^\d+$/.test(rest.slice(1))) {
      return { host, port: rest.slice(1) };
    }
    // 拒绝非法尾缀（如 [::1]:evil 或 [::1]attacker.com）
    return { host: "", port: null };
  }
  if (trimmed.includes("[") || trimmed.includes("]")) {
    return { host: "", port: null };
  }
  const colon = trimmed.lastIndexOf(":");
  if (
    colon > 0 &&
    /^\d+$/.test(trimmed.slice(colon + 1)) &&
    !trimmed.slice(0, colon).includes(":")
  ) {
    // 尾随纯数字端口段且主机部分无多冒号（排除裸 IPv6 形态被误拆）
    return { host: trimmed.slice(0, colon), port: trimmed.slice(colon + 1) };
  }
  return { host: trimmed, port: null };
}

/**
 * `/mcp` 网关 Host 受信判定（M18 / ADR-094，替代 routes 内回环硬锁）：
 * Host 头允许携带任意合法端口；受信条目未写端口 = 任意端口皆可，写了端口须精确一致。
 * 判定纯函数、无环境副作用，供 `routes/mcp.ts` 与测试共用。
 */
export function isTrustedMcpHost(rawHost: string, trustedHosts: readonly string[]): boolean {
  const candidate = splitTrustedHostEntry(rawHost);
  if (candidate.host === "") return false;
  for (const entry of trustedHosts) {
    const trusted = splitTrustedHostEntry(entry);
    if (
      trusted.host === candidate.host &&
      (trusted.port === null || trusted.port === candidate.port)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * `/mcp` 网关 Origin 受信判定：协议与主机名须一致。端口语义分两档——回环条目任意端口
 * 皆可（保持既有回环语义）；显式配置条目端口严格（未写端口 = 仅默认端口省略形态，
 * 不得隐式放大到任意端口）。非法 URL 一律不受信（fail-closed）。
 */
export function isTrustedMcpOrigin(rawOrigin: string, trustedOrigins: readonly string[]): boolean {
  const trimmed = rawOrigin.trim();
  if (trimmed.length === 0 || trimmed.endsWith("/")) {
    return false;
  }
  let candidate: URL;
  try {
    candidate = new URL(trimmed);
  } catch {
    return false;
  }
  // 标准 HTTP Origin 不允许携带路径、查询串、片段或 userinfo
  if (
    candidate.pathname !== "/" ||
    candidate.search !== "" ||
    candidate.hash !== "" ||
    candidate.username !== "" ||
    candidate.password !== ""
  ) {
    return false;
  }
  for (const entry of trustedOrigins) {
    let trusted: URL;
    try {
      trusted = new URL(entry.trim());
    } catch {
      continue;
    }
    if (trusted.protocol !== candidate.protocol) continue;
    if (trusted.hostname !== candidate.hostname) continue;
    if (trusted.port !== "") {
      if (trusted.port !== candidate.port) continue;
    } else if (!isLoopbackHost(trusted.hostname) && candidate.port !== "") {
      continue;
    }
    return true;
  }
  return false;
}

/** 最终生效受信 Host 集 = 回环默认集 ∪ 显式配置（fail-closed：零配置即仅回环）。 */
export function deriveMcpTrustedHosts(configured: readonly string[]): string[] {
  const hosts = new Set<string>(LOOPBACK_HOSTS);
  for (const entry of configured) {
    if (entry.trim().length === 0) continue;
    const canonical = splitTrustedHostEntry(entry);
    if (canonical.host === "") continue;
    if (canonical.port === null) {
      hosts.add(canonical.host);
    } else {
      const formattedHost = canonical.host.includes(":") ? `[${canonical.host}]` : canonical.host;
      hosts.add(`${formattedHost}:${canonical.port}`);
    }
  }
  return [...hosts];
}

/** 最终生效受信 Origin 集 = 回环默认形态 ∪ 显式配置（原样保留条目，判定时解析）。 */
export function deriveMcpTrustedOrigins(configured: readonly string[]): string[] {
  const origins = new Set<string>(LOOPBACK_ORIGIN_ENTRIES);
  for (const entry of configured) {
    const trimmed = entry.trim();
    if (trimmed.length > 0) {
      origins.add(trimmed);
    }
  }
  return [...origins];
}

const loadedEnvPaths = new Set<string>();

/**
 * 原生 .env 加载（契约 06 §2.5，ADR-051）：Node 22+ `process.loadEnvFile()`。
 */
export function loadDotEnv(dotEnvPath?: string): void {
  const loadKey = dotEnvPath ?? "<cwd>/.env";
  if (loadedEnvPaths.has(loadKey)) {
    return;
  }
  loadedEnvPaths.add(loadKey);
  try {
    if (dotEnvPath) {
      process.loadEnvFile(dotEnvPath);
    } else {
      process.loadEnvFile();
    }
  } catch {
    // 缺 .env 文件静默忽略
  }
}

loadDotEnv();

function parseCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseOidcConfig(env: NodeJS.ProcessEnv): OidcConfig | null {
  const issuer = env.CHEESES_OIDC_ISSUER?.trim() || "";
  const clientId = env.CHEESES_OIDC_CLIENT_ID?.trim() || "";
  const clientSecret = env.CHEESES_OIDC_CLIENT_SECRET?.trim() || "";
  const redirectUri = env.CHEESES_OIDC_REDIRECT_URI?.trim() || "";
  if (!issuer && !clientId && !redirectUri) {
    return null;
  }
  if (!issuer || !clientId || !redirectUri) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "OIDC 配置不完整，必须同时提供 CHEESES_OIDC_ISSUER、CHEESES_OIDC_CLIENT_ID 与 CHEESES_OIDC_REDIRECT_URI。",
    );
  }
  return { issuer, clientId, clientSecret, redirectUri };
}

/**
 * Fail-closed configuration loader (v2.0: supports LAN/proxy bind when authMode=required).
 */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  let rawLibraryDir = env.CHEESES_LIBRARY_DIR?.trim();
  if (!rawLibraryDir) {
    const hasRegistryContext = Boolean(
      env.CHEESES_LIBRARY_REGISTRY_PATH?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim(),
    );
    if (hasRegistryContext) {
      const registry = new LibraryRegistry(resolveDefaultRegistryPath(env));
      rawLibraryDir = registry.getActiveLibrary()?.root_path;
    }
  }
  if (!rawLibraryDir) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "缺少必配环境变量 CHEESES_LIBRARY_DIR，且知识库注册表中无已激活知识库，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "环境变量未设置且无已激活知识库" }],
        remediation:
          "请设置 CHEESES_LIBRARY_DIR=/path/to/your-knowledge-vault 后重新启动 cheeses。",
      },
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(rawLibraryDir);
  } catch (err) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "CHEESES_LIBRARY_DIR 指向的目录不存在或不可访问，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "目标目录不存在或无访问权限" }],
        remediation: "请确认 CHEESES_LIBRARY_DIR 指向一个真实存在且当前用户可读写的本地目录。",
        cause: err,
      },
    );
  }

  if (!stat.isDirectory()) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "CHEESES_LIBRARY_DIR 必须指向目录而非普通文件，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "路径不是目录" }],
        remediation: "请将 CHEESES_LIBRARY_DIR 设置为知识库根目录路径。",
      },
    );
  }

  const libraryRealDir = fs.realpathSync(rawLibraryDir);
  const libraryName = path.basename(libraryRealDir);

  const rawAuthMode = env.CHEESES_AUTH_MODE?.trim() || "required";
  const parsedAuthMode = AuthModeSchema.safeParse(rawAuthMode);
  if (!parsedAuthMode.success) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      `无效的认证模式配置 CHEESES_AUTH_MODE=${rawAuthMode}。`,
      {
        details: [
          { field: "CHEESES_AUTH_MODE", message: "仅支持 required 或 disabled_local_only" },
        ],
      },
    );
  }
  const authMode = parsedAuthMode.data;

  const host = env.HOST?.trim() || "127.0.0.1";
  if (authMode === "disabled_local_only" && !isLoopbackHost(host)) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      `免登录模式（disabled_local_only）仅允许监听本机回环地址（127.0.0.1 / localhost / ::1），已拒绝 HOST=${host}（fail-closed）。`,
      {
        details: [
          {
            field: "HOST",
            message: `非回环地址 "${host}" 禁止关闭认证`,
          },
        ],
        remediation: "请将 CHEESES_AUTH_MODE 设为 required，或将 HOST 设为 127.0.0.1。",
      },
    );
  }

  const rawPort = env.PORT?.trim() || "3100";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new CheesesError(500, "CONFIG_ERROR", `无效的监听端口配置 PORT=${rawPort}。`, {
      details: [{ field: "PORT", message: "端口必须为 1-65535 之间的整数" }],
      remediation: "请设置有效的 PORT（默认 3100）。",
    });
  }

  const rawCookieSecure = env.CHEESES_COOKIE_SECURE?.trim() || "auto";
  if (rawCookieSecure !== "auto" && rawCookieSecure !== "true" && rawCookieSecure !== "false") {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      `无效的 Cookie 安全策略 CHEESES_COOKIE_SECURE=${rawCookieSecure}。`,
    );
  }

  const trustProxy = env.CHEESES_TRUST_PROXY?.trim().toLowerCase() === "true";

  return {
    libraryDir: rawLibraryDir,
    libraryRealDir,
    libraryName,
    host,
    port,
    authMode,
    cookieSecure: rawCookieSecure,
    trustProxy,
    sessionSecret: env.CHEESES_SESSION_SECRET?.trim() || "",
    oidc: parseOidcConfig(env),
    trustedHosts: parseCsvEnv(env.CHEESES_TRUSTED_HOSTS),
    trustedOrigins: parseCsvEnv(env.CHEESES_TRUSTED_ORIGINS),
    mcpTrustedHosts: deriveMcpTrustedHosts(parseCsvEnv(env.CHEESES_TRUSTED_HOSTS)),
    mcpTrustedOrigins: deriveMcpTrustedOrigins(parseCsvEnv(env.CHEESES_TRUSTED_ORIGINS)),
  };
}
