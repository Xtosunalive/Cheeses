import { type AuthContext, CheesesError } from "@cheeses/shared";
import type { Context } from "hono";
import type { z } from "zod";

export interface AppEnv {
  Variables: {
    auth: AuthContext;
  };
}

export async function parseJsonBody<T>(
  c: Context<AppEnv>,
  schema: z.ZodType<T>,
  options?: { readonly allowEmptyBody?: boolean },
): Promise<T> {
  let raw: unknown;
  if (options?.allowEmptyBody) {
    const text = await c.req.text();
    if (text.trim().length === 0) {
      return schema.parse({});
    }
    try {
      raw = JSON.parse(text);
    } catch {
      throw new CheesesError(422, "VALIDATION_ERROR", "请求体必须是合法的 JSON 格式。", {
        remediation: "请确认请求头包含 Content-Type: application/json 且请求体为有效 JSON。",
      });
    }
    return schema.parse(raw);
  }
  try {
    raw = await c.req.json();
  } catch {
    throw new CheesesError(422, "VALIDATION_ERROR", "请求体必须是合法的 JSON 格式。", {
      remediation: "请确认请求头包含 Content-Type: application/json 且请求体为有效 JSON。",
    });
  }
  return schema.parse(raw);
}

export function parseQuery<T>(c: Context<AppEnv>, schema: z.ZodType<T>): T {
  const rawQuery = c.req.query();
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawQuery)) {
    if (value !== "") {
      cleaned[key] = value;
    }
  }
  return schema.parse(cleaned);
}
