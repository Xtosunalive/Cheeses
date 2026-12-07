import fs from "node:fs";
import path from "node:path";
import { type AuthMode, AuthModeSchema, CheesesError } from "@cheeses/shared";

export type CookieSecureMode = "auto" | "true" | "false";

export interface OidcConfig {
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
  readonly sessionSecret: string;
  readonly oidc: OidcConfig | null;
  readonly trustedHosts: readonly string[];
  readonly trustedOrigins: readonly string[];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackHost(rawHost: string): boolean {
  const normalized = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized);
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
  const rawLibraryDir = env.CHEESES_LIBRARY_DIR?.trim();
  if (!rawLibraryDir) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "缺少必配环境变量 CHEESES_LIBRARY_DIR，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "环境变量未设置或为空" }],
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

  return {
    libraryDir: rawLibraryDir,
    libraryRealDir,
    libraryName,
    host,
    port,
    authMode,
    cookieSecure: rawCookieSecure,
    sessionSecret: env.CHEESES_SESSION_SECRET?.trim() || "",
    oidc: parseOidcConfig(env),
    trustedHosts: parseCsvEnv(env.CHEESES_TRUSTED_HOSTS),
    trustedOrigins: parseCsvEnv(env.CHEESES_TRUSTED_ORIGINS),
  };
}
