import { type DestinationStream, type Logger, pino } from "pino";
import { loadDotEnv } from "../boot/config.js";
import { correlationLogMixin } from "./correlation-context.js";

/**
 * 全局日志出口（ADR-051）：`pino redact` 单点脱敏——任何可能携带密钥的键
 * （apiKey / api_key / authorization / bearer / token / password / secret 等）
 * 在任何日志出口一律替换为 `[Redacted]`，密钥本体只存 `.env` 绝不入日志。
 * 日志级别经 `CHEESES_LOG_LEVEL` 可调；测试环境默认静音（零噪声输出）。
 */

export const LOG_REDACTED_PLACEHOLDER = "[Redacted]";

/** 敏感键名单（含常见命名变体；`.env` 变量名本身不是密钥，不入名单）。 */
const SENSITIVE_KEYS = [
  "authorization",
  "Authorization",
  "apiKey",
  "api_key",
  "openai_api_key",
  "openaiApiKey",
  "bearerToken",
  "bearer_token",
  "AuthorizationHeader",
  "mcp_bearer_token",
  "mcpBearerToken",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "token",
  "password",
  "secret",
  "client_secret",
  "privateKey",
  "private_key",
] as const;

/**
 * pino redact 只支持「逐级通配」，无中缀 `*key*`；此处为每个敏感键生成
 * 顶层 + 前两级嵌套 + 数组元素的路径，覆盖服务端日志的全部常规形态。
 */
function buildRedactPaths(): string[] {
  const paths: string[] = [];
  for (const key of SENSITIVE_KEYS) {
    paths.push(key);
    paths.push(`*.${key}`);
    paths.push(`*.*.${key}`);
    paths.push(`*[*].${key}`);
    paths.push(`*.*[*].${key}`);
  }
  return paths;
}

function resolveLogLevel(): string {
  loadDotEnv();
  const explicit = process.env.CHEESES_LOG_LEVEL?.trim().toLowerCase();
  if (explicit) {
    return explicit;
  }
  // 测试环境静音：vitest 注入 VITEST=true；保持输出零噪声。
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return "silent";
  }
  return "info";
}

/**
 * 创建全局 logger（默认 STDOUT；`destination` 仅供测试注入内存流）。
 * `levelOverride` 仅测试用：测试环境默认级别为 silent（零噪声），脱敏断言需显式开启。
 */
export function createCheesesLogger(
  destination?: DestinationStream,
  levelOverride?: string,
): Logger {
  return pino(
    {
      level: levelOverride ?? resolveLogLevel(),
      redact: {
        paths: buildRedactPaths(),
        censor: LOG_REDACTED_PLACEHOLDER,
      },
      base: undefined, // 不输出 pid/hostname（本机单用户场景无诊断价值，且避免噪声）
      // v2.1 M19（契约 07 §2.5）：请求上下文存在时随每条日志绑定 request_id / correlation_id。
      mixin: correlationLogMixin,
    },
    destination,
  );
}

export const logger: Logger = createCheesesLogger();
