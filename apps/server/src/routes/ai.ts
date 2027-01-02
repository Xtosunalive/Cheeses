import { API_PATHS, TestAiModelRequestSchema, UpdateAiModelsRequestSchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { AiService } from "../domains/ai/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner, requireOwner } from "./middleware/auth.js";

/**
 * AI 引擎 routes（契约 07 §2.2，仅 LocalOwner 读面 + 模型槽位配置与连通实测）。
 */
export function createAiRoutes(ai: AiService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.AI_STATUS, (c) => {
      return c.json(ai.getStatus(), 200);
    })
    .get(API_PATHS.AI_MODELS_PROBE_LOCAL, async (c) => {
      requireOwner(c.get("auth"));
      const result = await ai.probeLocalModels();
      return c.json(result, 200);
    })
    .post(API_PATHS.AI_MODELS_TEST, async (c) => {
      const body = await parseJsonBody(c, TestAiModelRequestSchema);
      const result = await ai.testModel(body);
      return c.json(result, 200);
    })
    .patch(API_PATHS.SETTINGS_AI_MODELS, async (c) => {
      requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, UpdateAiModelsRequestSchema);
      const result = ai.updateAiModels(body);
      return c.json(result, 200);
    });
}
