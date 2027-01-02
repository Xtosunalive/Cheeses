import fs from "node:fs";
import path from "node:path";
import { type AuthMode, CheesesError } from "@cheeses/shared";
import { LibraryRegistry, resolveDefaultRegistryPath } from "../core/library-registry.js";
import {
  canEnterWelcomeModePure,
  deriveMcpTrustedHosts,
  deriveMcpTrustedOrigins,
  isLoopbackHost,
  isTrustedMcpHost,
  isTrustedMcpOrigin,
  resolveAuthModePure,
} from "./config-pure.js";

export {
  canEnterWelcomeModePure,
  deriveMcpTrustedHosts,
  deriveMcpTrustedOrigins,
  isLoopbackHost,
  isTrustedMcpHost,
  isTrustedMcpOrigin,
  resolveAuthModePure,
};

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
  /** 无库冷启动 Welcome 模式（仅本机回环、非代理、免登录且无激活库时为 true）。 */
  readonly welcomeMode: boolean;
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
   * v2.0 M18（ADR-094 / R19）：`/mcp` 网关受信集合的最终生效形态 =
   * 回环默认集 ∪ `CHEESES_TRUSTED_HOSTS / CHEESES_TRUSTED_ORIGINS` 显式配置。
   */
  readonly mcpTrustedHosts: readonly string[];
  readonly mcpTrustedOrigins: readonly string[];
}

export interface LoadServerConfigOptions {
  /** 为 true 时禁止进入 Welcome 模式，无库一律 fail-closed（如 `mcp-stdio` 入口）。 */
  readonly requireLibrary?: boolean;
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

function resolveValidatedLibraryDir(rawLibraryDir: string): {
  readonly libraryDir: string;
  readonly libraryRealDir: string;
  readonly libraryName: string;
} {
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
  return {
    libraryDir: rawLibraryDir,
    libraryRealDir,
    libraryName: path.basename(libraryRealDir),
  };
}

/**
 * Fail-closed configuration loader (v3.16 AC-R15-05 / AC-R7-12):
 * - 回环且非代理且未显式指定 `CHEESES_AUTH_MODE` 时默认 `disabled_local_only`；
 * - 显式传入坏路径、非回环、`CHEESES_TRUST_PROXY=true`、显式 `required` 无库或
 *   `requireLibrary: true`（`mcp-stdio`）均严格 fail-closed 拒启；
 * - 仅回环非代理免登录且无激活库时允许进入 Welcome 模式。
 */
export function loadServerConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadServerConfigOptions = {},
): ServerConfig {
  const host = env.HOST?.trim() || "127.0.0.1";
  const trustProxy = env.CHEESES_TRUST_PROXY?.trim().toLowerCase() === "true";
  const authMode = resolveAuthModePure({
    explicitAuthMode: env.CHEESES_AUTH_MODE,
    host,
    trustProxy,
  });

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

  const rawExplicitDir = env.CHEESES_LIBRARY_DIR;
  if (rawExplicitDir !== undefined && rawExplicitDir.length > 0 && rawExplicitDir.trim() === "") {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "CHEESES_LIBRARY_DIR 不能为空白字符串，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "目录路径为空白字符串" }],
        remediation: "请传入真实存在的本地目录路径，或移除 CHEESES_LIBRARY_DIR 进入欢迎页。",
      },
    );
  }

  const explicitDir = rawExplicitDir?.trim() || "";
  const canWelcome = canEnterWelcomeModePure({
    requireLibrary: options.requireLibrary === true,
    hasExplicitLibraryDir: explicitDir.length > 0,
    authMode,
    host,
    trustProxy,
  });

  let libraryDir = "";
  let libraryRealDir = "";
  let libraryName = "";
  let welcomeMode = false;

  if (explicitDir.length > 0) {
    const resolved = resolveValidatedLibraryDir(explicitDir);
    libraryDir = resolved.libraryDir;
    libraryRealDir = resolved.libraryRealDir;
    libraryName = resolved.libraryName;
  } else {
    let registryActiveDir: string | undefined;
    const hasRegistryContext = Boolean(
      env.CHEESES_LIBRARY_REGISTRY_PATH?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim(),
    );
    if (hasRegistryContext) {
      const registry = new LibraryRegistry(resolveDefaultRegistryPath(env));
      registryActiveDir = registry.getActiveLibrary()?.root_path;
    }

    if (registryActiveDir) {
      try {
        const resolved = resolveValidatedLibraryDir(registryActiveDir);
        libraryDir = resolved.libraryDir;
        libraryRealDir = resolved.libraryRealDir;
        libraryName = resolved.libraryName;
      } catch (err) {
        if (!canWelcome) {
          throw err;
        }
        welcomeMode = true;
      }
    } else if (canWelcome) {
      welcomeMode = true;
    } else {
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
  }

  return {
    libraryDir,
    libraryRealDir,
    libraryName,
    welcomeMode,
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
