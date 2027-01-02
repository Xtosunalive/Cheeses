import { type AuthMode, AuthModeSchema, CheesesError } from "@cheeses/shared";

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
    return { host: trimmed.slice(0, colon), port: trimmed.slice(colon + 1) };
  }
  return { host: trimmed, port: null };
}

/**
 * `/mcp` 网关 Host 受信判定（M18 / ADR-094）：
 * Host 头允许携带任意合法端口；受信条目未写端口 = 任意端口皆可，写了端口须精确一致。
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
 * `/mcp` 网关 Origin 受信判定：协议与主机名须一致。回环条目任意端口皆可；
 * 显式配置条目端口严格。非法 URL 一律不受信（fail-closed）。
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

/** 最终生效受信 Origin 集 = 回环默认形态 ∪ 显式配置。 */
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

/**
 * 解析认证模式（v3.16 AC-R15-05 / ADR-136）：
 * - 未显式设 `CHEESES_AUTH_MODE` 时：仅回环监听且 `!trustProxy` 默认 `disabled_local_only`，否则 `required`；
 * - 显式设 `disabled_local_only` 时：非回环或 `CHEESES_TRUST_PROXY=true` 一律 fail-closed 拒启。
 */
export function resolveAuthModePure(input: {
  readonly explicitAuthMode: string | undefined;
  readonly host: string;
  readonly trustProxy: boolean;
}): AuthMode {
  const trimmed = input.explicitAuthMode?.trim() ?? "";
  let authMode: AuthMode;
  if (trimmed.length > 0) {
    const parsed = AuthModeSchema.safeParse(trimmed);
    if (!parsed.success) {
      throw new CheesesError(
        500,
        "CONFIG_ERROR",
        `无效的认证模式配置 CHEESES_AUTH_MODE=${trimmed}。`,
        {
          details: [
            { field: "CHEESES_AUTH_MODE", message: "仅支持 required 或 disabled_local_only" },
          ],
        },
      );
    }
    authMode = parsed.data;
  } else {
    authMode = isLoopbackHost(input.host) && !input.trustProxy ? "disabled_local_only" : "required";
  }

  if (authMode === "disabled_local_only" && !isLoopbackHost(input.host)) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      `免登录模式（disabled_local_only）仅允许监听本机回环地址（127.0.0.1 / localhost / ::1），已拒绝 HOST=${input.host}（fail-closed）。`,
      {
        details: [{ field: "HOST", message: `非回环地址 "${input.host}" 禁止关闭认证` }],
        remediation: "请将 CHEESES_AUTH_MODE 设为 required，或将 HOST 设为 127.0.0.1。",
      },
    );
  }

  if (authMode === "disabled_local_only" && input.trustProxy) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "免登录模式（disabled_local_only）与 CHEESES_TRUST_PROXY=true 不能同时启用，已拒绝启动（fail-closed）。",
      {
        details: [
          {
            field: "CHEESES_TRUST_PROXY",
            message: "反向代理转发模式必须启用 required 认证",
          },
        ],
        remediation: "请将 CHEESES_AUTH_MODE 设为 required，或关闭 CHEESES_TRUST_PROXY。",
      },
    );
  }

  return authMode;
}

/**
 * 判定无激活库时是否允许进入无库冷启动 Welcome 模式（AC-R7-12 / ADR-136）：
 * 仅 HTTP 入口 + 未显式传目录 + 回环监听 + 非代理 + `disabled_local_only` 才放行。
 */
export function canEnterWelcomeModePure(input: {
  readonly requireLibrary: boolean;
  readonly hasExplicitLibraryDir: boolean;
  readonly authMode: AuthMode;
  readonly host: string;
  readonly trustProxy: boolean;
}): boolean {
  return (
    !input.requireLibrary &&
    !input.hasExplicitLibraryDir &&
    input.authMode === "disabled_local_only" &&
    isLoopbackHost(input.host) &&
    !input.trustProxy
  );
}
