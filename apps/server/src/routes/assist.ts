import {
  API_PATHS,
  DedupeAcceptRequestSchema,
  DedupeBatchAcceptRequestSchema,
  DedupeRejectRequestSchema,
  DedupeScanQuerySchema,
  RelationPreviewQuerySchema,
  RelationSuggestionAcceptRequestSchema,
  RelationSuggestionRejectRequestSchema,
  RelationSuggestionsQuerySchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { AssistService } from "../domains/assist/index.js";
import type { AssistAdoptionService } from "../domains/governance/index.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";

/**
 * v3.0 M23 建库辅助路由（Rule 8b-1：仅经 domains 门面发起读写；Rule 9：全局 AuthStack
 * 先行——required 模式未认证统一 401，disabled 模式由回环守卫兜底）。
 * 读：任意已登录身份（候选作者可见性在域内按 ADR-094 过滤）；
 * 写：一律经 AssistAdoptionService 的 TALOS 三态裁决（直行 / 202 转 Steward 提案 / 拒绝）。
 */
export function createAssistRoutes(assist: AssistService, adoption: AssistAdoptionService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.ASSIST_DEDUPE, (c) => {
      const query = parseQuery(c, DedupeScanQuerySchema);
      return c.json(assist.scanDedupe(query, c.get("auth")), 200);
    })
    .get(API_PATHS.ASSIST_RELATION_SUGGESTIONS, (c) => {
      const query = parseQuery(c, RelationSuggestionsQuerySchema);
      return c.json(assist.scanRelationSuggestions(query, c.get("auth")), 200);
    })
    .get(API_PATHS.ASSIST_RELATION_PREVIEW, (c) => {
      const query = parseQuery(c, RelationPreviewQuerySchema);
      return c.json(assist.previewRelation(query), 200);
    })
    .get(API_PATHS.ASSIST_CLEANUP, (c) => {
      return c.json(assist.scanCleanupList(), 200);
    })
    .post(API_PATHS.ASSIST_DEDUPE_ACCEPT, async (c) => {
      const body = await parseJsonBody(c, DedupeAcceptRequestSchema);
      const result = await adoption.acceptDedupe(body, c.get("auth"));
      return c.json(result, result.queued ? 202 : 200);
    })
    .post(API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT, async (c) => {
      const body = await parseJsonBody(c, DedupeBatchAcceptRequestSchema);
      const result = await adoption.batchAcceptDedupe(body.items, c.get("auth"));
      return c.json(result, result.queued_count > 0 ? 202 : 200);
    })
    .post(API_PATHS.ASSIST_DEDUPE_REJECT, async (c) => {
      const body = await parseJsonBody(c, DedupeRejectRequestSchema);
      return c.json(await adoption.rejectDedupe(body, c.get("auth")), 200);
    })
    .post(API_PATHS.ASSIST_RELATION_ACCEPT, async (c) => {
      const body = await parseJsonBody(c, RelationSuggestionAcceptRequestSchema);
      const result = await adoption.acceptRelationSuggestion(body, c.get("auth"));
      return c.json(result, result.queued ? 202 : 200);
    })
    .post(API_PATHS.ASSIST_RELATION_REJECT, async (c) => {
      const body = await parseJsonBody(c, RelationSuggestionRejectRequestSchema);
      return c.json(await adoption.rejectRelationSuggestion(body, c.get("auth")), 200);
    });
}
