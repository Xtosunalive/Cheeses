import { logger } from "./logger.js";

/**
 * 单源带结构化告警日志的 JSON 列解析原语（v2.3 M21 收敛 core/ 静默兜底）：
 * - 空值/非字符串返回空集合（正常缺省态，不打告警）；
 * - 非法 JSON 或类型不匹配时通过 `logger.warn` 记录上下文，保留既有容错回退语义。
 */

function parseJsonValue(raw: unknown, context: string): unknown | undefined {
  if (typeof raw !== "string" || raw.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    logger.warn(
      { context, err: err instanceof Error ? err.message : String(err) },
      "SQLite JSON 列解析失败，已回退空值",
    );
    return undefined;
  }
}

export function parseJsonStringArray(raw: unknown, context = "json_string_array"): string[] {
  const parsed = parseJsonValue(raw, context);
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) {
    logger.warn({ context, actualType: typeof parsed }, "SQLite JSON 列期望数组，已回退空数组");
    return [];
  }
  return parsed.filter((item): item is string => typeof item === "string");
}

export function parseJsonArrayRaw(raw: unknown, context = "json_array"): unknown[] {
  const parsed = parseJsonValue(raw, context);
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) {
    logger.warn({ context, actualType: typeof parsed }, "SQLite JSON 列期望数组，已回退空数组");
    return [];
  }
  return parsed;
}

export function parseJsonObject(raw: unknown, context = "json_object"): Record<string, unknown> {
  const parsed = parseJsonValue(raw, context);
  if (parsed === undefined) return {};
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    logger.warn(
      { context, actualType: Array.isArray(parsed) ? "array" : typeof parsed },
      "SQLite JSON 列期望对象，已回退空对象",
    );
    return {};
  }
  return { ...(parsed as Record<string, unknown>) };
}

export function parseJsonStringRecord(
  raw: unknown,
  context = "json_string_record",
): Record<string, string> {
  const obj = parseJsonObject(raw, context);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}
