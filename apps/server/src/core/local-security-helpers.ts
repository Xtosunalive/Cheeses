import crypto from "node:crypto";
import { CheesesError, MCP_BEARER_TOKEN_BYTES } from "@cheeses/shared";

/**
 * `.cheeses/local-security.json` 读写辅助（自 `core/local-security.ts` 拆出以守单文件
 * 400 行红线）：AI 模型条目合并校验与令牌生成。纯函数、零 I/O。
 */

/** ADR-058：模型条目局部合并（URL/模型名/密钥 clearing 校验；非法返 422 失败零副作用）。 */
export function mergeStoredAiModelEntry(
  prev: { readonly base_url: string; readonly model: string; readonly api_key: string } | undefined,
  patch: {
    readonly base_url?: string;
    readonly model?: string;
    readonly api_key?: string;
    readonly clear_api_key?: boolean;
  },
  fieldPrefix: string,
): { base_url: string; model: string; api_key: string } {
  const baseUrl = (patch.base_url ?? prev?.base_url ?? "").trim();
  if (baseUrl.length > 0) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(baseUrl);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      throw new CheesesError(422, "VALIDATION_ERROR", "模型接口地址必须是合法的 http(s) URL。", {
        details: [{ field: `${fieldPrefix}.base_url`, message: "仅允许合法 http/https URL" }],
        remediation:
          "请填写完整地址，例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1。",
      });
    }
  }
  const model = (patch.model ?? prev?.model ?? "").trim();
  const nextKey = patch.api_key?.trim() ?? "";
  const apiKey = patch.clear_api_key ? "" : nextKey.length > 0 ? nextKey : (prev?.api_key ?? "");
  return { base_url: baseUrl, model, api_key: apiKey };
}

/** 32 字节随机 hex（MCP Bearer / 会话密钥共用）。 */
export function generateBearerToken(): string {
  return crypto.randomBytes(MCP_BEARER_TOKEN_BYTES).toString("hex");
}
