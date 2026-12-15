import {
  API_PATHS,
  CheesesError,
  PassageContextQuerySchema,
  PassageSearchQuerySchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type {
  PassageIssuesService,
  PassageRelatedRecordsService,
  PassageRetrievalService,
} from "../domains/passages/index.js";
import type { AppEnv } from "./helpers.js";

/**
 * 原段取材、共同线索相关记录与问题文件只读薄路由（v3.6 M36 D22 / ≤ 200 行）：
 * - 已按 ADR-115 退出手工原段关系写入口（POST/DELETE/PATCH /api/passages/links*）；
 * - 全部端点均为只读查询，由全局 AuthStack 统一把守。
 */
export function createPassagesRoutes(
  retrieval: PassageRetrievalService,
  relatedRecords: PassageRelatedRecordsService,
  issues: PassageIssuesService,
): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get(API_PATHS.PASSAGES_SEARCH, async (c) => {
    const rawQuery = c.req.query();
    const parsed = PassageSearchQuerySchema.parse(rawQuery);
    const auth = c.get("auth");
    const result = await retrieval.search(parsed, auth);
    return c.json({
      ...result,
      items: relatedRecords.attachRelatedCounts(result.items, auth),
    });
  });

  router.get(API_PATHS.PASSAGE_FOLLOWUPS, (c) => {
    const passageId = c.req.param("id");
    const auth = c.get("auth");
    const result = relatedRecords.getRelatedRecords(passageId, auth);
    if (!result) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原段或无权访问：${passageId}`);
    }
    return c.json(result);
  });

  router.get(API_PATHS.PASSAGE_CONTEXT, (c) => {
    const passageId = c.req.param("id");
    const parsed = PassageContextQuerySchema.parse(c.req.query());
    const auth = c.get("auth");
    const ctx = retrieval.getContext(passageId, parsed.before, parsed.after, auth);
    if (!ctx) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原段或无权访问：${passageId}`);
    }
    return c.json(ctx);
  });

  router.get(API_PATHS.PASSAGES_PROBLEM_FILES, (c) => {
    const auth = c.get("auth");
    return c.json(issues.listProblemFiles(auth));
  });

  return router;
}
