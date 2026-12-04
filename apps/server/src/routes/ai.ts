import { API_PATHS, TestAiModelRequestSchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { AiService } from "../domains/ai/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";

/**
 * AI 引擎 routes（契约 07 §2.2「1.0 新」，仅 LocalOwner 读面；AI/PII 严禁写真身）：
 * - AI 状态查询：`.env` 脱敏槽位状态 + last_run + 待处理授权变更数 +
 *   `ai_preferences`（0 明文密钥）；
 * - 模型连通实测：按 `{task}` 实测单槽位连通（绝不静默回落），无论成败均以契约
 *   形态 200 返回 `{ ok, provider, model, latency_ms, error? }`。
 * 发现运行与 Wiki 草稿路由归 M9（ADR-055），本期严禁提前挂载。
 */
export function createAiRoutes(ai: AiService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.AI_STATUS, (c) => {
      return c.json(ai.getStatus(), 200);
    })
    .post(API_PATHS.AI_MODELS_TEST, async (c) => {
      const body = await parseJsonBody(c, TestAiModelRequestSchema);
      const result = await ai.testModel(body);
      return c.json(result, 200);
    });
}
